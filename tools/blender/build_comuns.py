"""
Áreas comuns do tour (M-11): monta o térreo (hall, academia, salão de festas) ou o rooftop no Blender a partir de
bake/comuns-<pavimento>.json (tools/blender/export-comuns.ts) e renderiza os panoramas equirretangulares dos nós.
Chamado por tools/blender/comuns.mjs (npm run panos -- --tipologia=comum):

    blender -b --factory-startup -noaudio --python-exit-code 1 -P tools/blender/build_comuns.py -- \
        --in=bake/comuns-rooftop.json --out=panos-src/comum --modo=preview --hora=dia [--nos=rooftop] \
        [--samples=N] [--res=N] [--planta] [--force] [--blend=bake/comuns-rooftop.blend]

Reaproveita materiais, peças, câmera e render de build_apartment.py (importado só pelas funções) e a cidade/céu de
cidade.py. Saída: panos-src/comum/<no>/<hora>_unica[_preview].png (as áreas comuns não variam por faixa de vista).
Rooftop: "dia" é o fim de tarde (sol a 10°, mesmo azimute do hero), com as luzes do pavilhão e da piscina acesas;
"noite" é a hora azul da M-10 com tudo aceso. Retomada: .tmp + rename; o que existe é pulado (--force refaz).
"""
import bpy
import json
import math
import os
import sys
import time

try:
    sys.stdout.reconfigure(line_buffering=True)
except Exception:
    pass
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import build_apartment as A  # noqa: E402
import cidade  # noqa: E402
from build_apartment import b, box, boxes_obj, col, cylinder, lin, mat, principled  # noqa: E402

EXPOSICAO = {"terreo": 1.0, "rooftop": 0.55}
EXPOSICAO_NOITE = {"terreo": 1.1, "rooftop": 0.9}
SOL_FIM_TARDE = (1.0, 0.68, 0.42)
SOL_FIM_TARDE_FORCA = 3.6
CEU_FIM_TARDE = 0.15
FILL_TERREO = 3.0  # W/m² no forro (pé-direito de 5,1 m: a luz das janelas não chega ao fundo)
FRIO = (0.78, 0.92, 1.0)  # luz da piscina


# ------------------------------------------------------------------ materiais novos (entram no cache do A.mat)
def _placas(name, w, h, c1, c2, junta, rough, junta_m=0.002, veio=None, nz=0.0):
    """Placas w × h (m) com junta, coordenadas em metros do objeto: no piso (x, y), nas paredes (x + y, z)."""
    m, nt, bsdf = principled(name)
    tc = nt.nodes.new("ShaderNodeTexCoord")
    sep = nt.nodes.new("ShaderNodeSeparateXYZ")
    nt.links.new(tc.outputs["Object"], sep.inputs[0])
    geo = nt.nodes.new("ShaderNodeNewGeometry")
    nsep = nt.nodes.new("ShaderNodeSeparateXYZ")
    nt.links.new(geo.outputs["Normal"], nsep.inputs[0])
    nabs = nt.nodes.new("ShaderNodeMath")
    nabs.operation = "ABSOLUTE"
    nt.links.new(nsep.outputs["Z"], nabs.inputs[0])
    soma = nt.nodes.new("ShaderNodeMath")
    soma.operation = "ADD"
    nt.links.new(sep.outputs["X"], soma.inputs[0])
    nt.links.new(sep.outputs["Y"], soma.inputs[1])
    parede = nt.nodes.new("ShaderNodeCombineXYZ")
    nt.links.new(soma.outputs[0], parede.inputs["X"])
    nt.links.new(sep.outputs["Z"], parede.inputs["Y"])
    piso = nt.nodes.new("ShaderNodeCombineXYZ")
    nt.links.new(sep.outputs["X"], piso.inputs["X"])
    nt.links.new(sep.outputs["Y"], piso.inputs["Y"])
    mv = nt.nodes.new("ShaderNodeMix")
    mv.data_type = "VECTOR"
    nt.links.new(nabs.outputs[0], mv.inputs["Factor"])
    nt.links.new(parede.outputs[0], mv.inputs[4])
    nt.links.new(piso.outputs[0], mv.inputs[5])
    br = nt.nodes.new("ShaderNodeTexBrick")
    br.offset = 0.5 if veio else 0.0
    br.squash_frequency = 1
    br.inputs["Scale"].default_value = 1.0
    br.inputs["Mortar Size"].default_value = junta_m
    br.inputs["Mortar Smooth"].default_value = 0.2
    br.inputs["Bias"].default_value = 0.0
    br.inputs["Brick Width"].default_value = w
    br.inputs["Row Height"].default_value = h
    br.inputs["Color1"].default_value = lin(c1)
    br.inputs["Color2"].default_value = lin(c2)
    br.inputs["Mortar"].default_value = lin(junta)
    nt.links.new(mv.outputs[1], br.inputs["Vector"])
    cor = br.outputs["Color"]
    if veio:
        # Travertino: faixas horizontais suaves (veio no sentido do assentamento) + poros.
        wv = nt.nodes.new("ShaderNodeTexWave")
        wv.wave_type = "BANDS"
        wv.bands_direction = "Y"
        wv.inputs["Scale"].default_value = 1.3
        wv.inputs["Distortion"].default_value = 2.5
        wv.inputs["Detail"].default_value = 4.0
        nt.links.new(mv.outputs[1], wv.inputs["Vector"])
        cr = nt.nodes.new("ShaderNodeValToRGB")
        cr.color_ramp.elements[0].color = lin(veio[0])
        cr.color_ramp.elements[1].color = lin(veio[1])
        nt.links.new(wv.outputs["Fac"], cr.inputs["Fac"])
        mx = nt.nodes.new("ShaderNodeMix")
        mx.data_type = "RGBA"
        mx.blend_type = "MULTIPLY"
        mx.inputs["Factor"].default_value = 1.0
        nt.links.new(cor, mx.inputs["A"])
        nt.links.new(cr.outputs["Color"], mx.inputs["B"])
        cor = mx.outputs["Result"]
    if nz > 0:
        no = nt.nodes.new("ShaderNodeTexNoise")
        no.inputs["Scale"].default_value = 40.0
        no.inputs["Detail"].default_value = 6.0
        nt.links.new(tc.outputs["Object"], no.inputs["Vector"])
        mx2 = nt.nodes.new("ShaderNodeMix")
        mx2.data_type = "RGBA"
        mx2.blend_type = "MULTIPLY"
        mx2.inputs["Factor"].default_value = nz
        nt.links.new(cor, mx2.inputs["A"])
        nt.links.new(no.outputs["Color"], mx2.inputs["B"])
        cor = mx2.outputs["Result"]
    nt.links.new(cor, bsdf.inputs["Base Color"])
    bsdf.inputs["Roughness"].default_value = rough
    A.MATS[name] = m
    return m


def _solido(name, cor, rough, metal=0.0, nz=0.0):
    m, nt, bsdf = principled(name)
    bsdf.inputs["Base Color"].default_value = lin(cor)
    bsdf.inputs["Roughness"].default_value = rough
    bsdf.inputs["Metallic"].default_value = metal
    if nz > 0:
        tc = nt.nodes.new("ShaderNodeTexCoord")
        no = nt.nodes.new("ShaderNodeTexNoise")
        no.inputs["Scale"].default_value = 60.0
        no.inputs["Detail"].default_value = 8.0
        nt.links.new(tc.outputs["Object"], no.inputs["Vector"])
        mx = nt.nodes.new("ShaderNodeMix")
        mx.data_type = "RGBA"
        mx.blend_type = "MULTIPLY"
        mx.inputs["Factor"].default_value = nz
        mx.inputs["A"].default_value = lin(cor)
        nt.links.new(no.outputs["Color"], mx.inputs["B"])
        nt.links.new(mx.outputs["Result"], bsdf.inputs["Base Color"])
    A.MATS[name] = m
    return m


def _agua():
    """Água da piscina: vidro de IOR 1,333 com ondulação leve e absorção turquesa. Os raios de sombra a atravessam
    (sem cáusticas no Cycles, o fundo do tanque ficaria preto)."""
    m, nt, bsdf = principled("agua_piscina")
    bsdf.inputs["Base Color"].default_value = (1, 1, 1, 1)
    bsdf.inputs["Transmission Weight"].default_value = 1.0
    bsdf.inputs["IOR"].default_value = 1.333
    bsdf.inputs["Roughness"].default_value = 0.015
    tc = nt.nodes.new("ShaderNodeTexCoord")
    no = nt.nodes.new("ShaderNodeTexNoise")
    no.inputs["Scale"].default_value = 1.6
    no.inputs["Detail"].default_value = 3.0
    nt.links.new(tc.outputs["Object"], no.inputs["Vector"])
    bp = nt.nodes.new("ShaderNodeBump")
    bp.inputs["Strength"].default_value = 0.08
    bp.inputs["Distance"].default_value = 0.02
    nt.links.new(no.outputs["Fac"], bp.inputs["Height"])
    nt.links.new(bp.outputs["Normal"], bsdf.inputs["Normal"])
    lp = nt.nodes.new("ShaderNodeLightPath")
    tr = nt.nodes.new("ShaderNodeBsdfTransparent")
    mix = nt.nodes.new("ShaderNodeMixShader")
    nt.links.new(lp.outputs["Is Shadow Ray"], mix.inputs["Fac"])
    nt.links.new(bsdf.outputs["BSDF"], mix.inputs[1])
    nt.links.new(tr.outputs["BSDF"], mix.inputs[2])
    out = nt.nodes.get("Material Output")
    nt.links.new(mix.outputs["Shader"], out.inputs["Surface"])
    vol = nt.nodes.new("ShaderNodeVolumeAbsorption")
    vol.inputs["Color"].default_value = (0.5, 0.8, 0.82, 1)
    vol.inputs["Density"].default_value = 0.35
    nt.links.new(vol.outputs["Volume"], out.inputs["Volume"])
    A.MATS["agua_piscina"] = m
    return m


def materiais():
    # Deck do rooftop: a mesma madeira da sacada, mais clara e menos saturada (a da sacada, a céu aberto sob a
    # cobertura, ficava quase marrom-escura e apagava o forro da laje flutuante).
    A.TEXTURAS["deck_claro"] = ("wood_floor_deck", 2.0, "+2.4")
    for nd in mat("deck_claro").node_tree.nodes:
        if nd.type == "HUE_SAT":
            nd.inputs["Saturation"].default_value = 0.32  # cumaru envelhecido, não cerejeira
    _placas("travertino", 1.2, 0.6, "#dccdb3", "#d5c5aa", "#c4b496", 0.45, veio=("#e6dccb", "#f7f3ec"), nz=0.06)
    _placas("pedra_piso", 0.9, 0.9, "#d8d1c6", "#d0c9bd", "#b3ab9f", 0.32, nz=0.04)
    _placas("piso_externo", 0.6, 0.6, "#b9b2a6", "#aea79a", "#8f897e", 0.8, junta_m=0.006, nz=0.12)
    _placas("pastilha", 0.05, 0.05, "#a6d6d6", "#93cbcd", "#e6eeec", 0.12, junta_m=0.0025)
    _solido("pedra_clara", "#e2dbce", 0.5, nz=0.08)
    # Piso da academia: placas de borracha 1 × 1 m com granulado (o sólido liso virava uma mancha marrom-escura).
    _placas("borracha", 1.0, 1.0, "#5a5c5f", "#535558", "#2e2f31", 0.9, junta_m=0.0015, nz=0.35)
    _solido("borracha_lona", "#222325", 0.8, nz=0.1)
    _solido("visor", "#06080b", 0.06)
    _solido("bola", "#a5634b", 0.4)  # terracota da paleta do decorado
    _solido("eva", "#66735f", 0.75)  # colchonete sálvia (o linho oliva saía amarelado sob a luz quente)
    _solido("couro_preto", "#1d1b1a", 0.45)
    _agua()


# ------------------------------------------------------------------ peças procedurais das áreas comuns
def hcyl(name, cx, cy, cz, r, length, eixo, material):
    """Cilindro deitado (eixo 'x' ou 'z' da torre), centrado em (cx, cy, cz)."""
    o = cylinder(name, cx, cy - length / 2, cz, r, length, material, verts=16)
    o.rotation_euler = (math.pi / 2, 0, 0) if eixo == "z" else (0, math.pi / 2, 0)
    return o


PISO_INT = 0.012  # espessura do piso interno (export-comuns.ts): peça apoiada no chão começa aqui


def _local(r, f):
    """Eixos locais da peça: u de trás para a frente (para onde ela olha), v na largura. Retorna (L, W, M(u, v) → x, z)."""
    x0, z0, x1, z1 = r
    if f in ("l", "o"):
        L, W = x1 - x0, z1 - z0
        return L, W, (lambda u, v: (x0 + u, z0 + v)) if f == "l" else (lambda u, v: (x1 - u, z0 + v))
    L, W = z1 - z0, x1 - x0
    return L, W, (lambda u, v: (x0 + v, z0 + u)) if f == "n" else (lambda u, v: (x0 + v, z1 - u))


def _lbox(name, M, u0, v0, ya, u1, v1, yb, material, bevel=0.006):
    xa, za = M(u0, v0)
    xb, zb = M(u1, v1)
    box(name, min(xa, xb), ya, min(za, zb), max(xa, xb), yb, max(za, zb), material, bevel=bevel)


def _lcyl(name, M, f, u, v, yc, r, comp, eixo, material, verts=24):
    """Cilindro deitado no eixo local 'u' ou 'v', centrado em (u, v, yc)."""
    cx, cz = M(u, v)
    ex = "x" if (eixo == "u") == (f in ("l", "o")) else "z"
    o = cylinder(name, cx, yc - comp / 2, cz, r, comp, material, verts=verts)
    o.rotation_euler = (math.pi / 2, 0, 0) if ex == "z" else (0, math.pi / 2, 0)
    return o


def esfera(name, cx, cy, cz, r, material):
    import bmesh

    bm = bmesh.new()
    bmesh.ops.create_uvsphere(bm, u_segments=32, v_segments=16, radius=r)
    me = bpy.data.meshes.new(name)
    bm.to_mesh(me)
    bm.free()
    for pl in me.polygons:
        pl.use_smooth = True
    me.materials.append(mat(material))
    o = bpy.data.objects.new(name, me)
    o.location = b(cx, cy, cz)
    col("mobiliario").objects.link(o)
    return o


def proc_comum(p, y0, d):
    x0, z0, x1, z1 = p["r"]
    y = y0 + p.get("y", 0.0)
    h = p["h"]
    k = p["proc"]
    f = p.get("f") or "s"
    if k == "recepcao":
        # Balcão monolítico de travertino com tampo de freijó; mesa de trabalho mais baixa atrás.
        box(k + "_corpo", x0, y, z0, x1, y + h, z1, "travertino", bevel=0.01)
        box(k + "_tampo", x0 - 0.03, y + h, z0 - 0.03, x1 + 0.03, y + h + 0.04, z1 + 0.03, "freijo", bevel=0.004)
        bx0, bz0, bx1, bz1 = A.lado_rect((x0, z0, x1, z1), A.oposto(f), 0.4)
        ox, oz = {"n": (0, -0.4), "s": (0, 0.4), "l": (-0.4, 0), "o": (0.4, 0)}[f]
        box(k + "_trabalho", bx0 + ox + 0.05, y + 0.72, bz0 + oz, bx1 + ox - 0.05, y + 0.75, bz1 + oz, "freijo")
        return True
    if k == "esteira":
        # Deck com trilhos de alumínio e lona, capô do motor na frente, montantes e corrimãos tubulares, console com visor.
        L, W, M = _local(p["r"], f)
        y = y + PISO_INT
        _lbox(k + "_base", M, 0, 0, y + 0.03, L, W, y + 0.18, "escuro", bevel=0.02)
        for v0, v1 in ((0.02, 0.1), (W - 0.1, W - 0.02)):
            _lbox(k + "_trilho", M, 0.04, v0, y + 0.18, L - 0.34, v1, y + 0.195, "inox", bevel=0.003)
        _lbox(k + "_lona", M, 0.07, 0.11, y + 0.18, L - 0.36, W - 0.11, y + 0.193, "borracha_lona", bevel=0)
        _lbox(k + "_capo", M, L - 0.36, 0.03, y + 0.03, L, W - 0.03, y + 0.3, "escuro", bevel=0.04)
        for v in (0.06, W - 0.06):
            cx_, cz_ = M(L - 0.14, v)
            cylinder(k + "_montante", cx_, y + 0.28, cz_, 0.028, 0.95, "metal_preto", verts=16)
            _lcyl(k + "_corrimao", M, f, L - 0.42, v, y + 1.02, 0.018, 0.56, "u", "metal_preto", verts=16)
        _lbox(k + "_console", M, L - 0.32, 0.03, y + 1.18, L - 0.04, W - 0.03, y + 1.36, "escuro", bevel=0.025)
        _lbox(k + "_visor", M, L - 0.335, 0.2, y + 1.21, L - 0.32, W - 0.2, y + 1.33, "visor", bevel=0)
        _lcyl(k + "_pegador", M, f, L - 0.34, W / 2, y + 1.12, 0.017, W - 0.16, "v", "borracha_lona", verts=16)
        return True
    if k == "bike":
        # Bicicleta ergométrica: base com estabilizadores, volante carenado na frente, selim, guidão e visor.
        L, W, M = _local(p["r"], f)
        y = y + PISO_INT
        c = W / 2
        for u0 in (0.04, L - 0.14):
            _lbox(k + "_estab", M, u0, 0.02, y, u0 + 0.1, W - 0.02, y + 0.06, "metal_preto", bevel=0.012)
        _lbox(k + "_viga", M, 0.08, c - 0.04, y + 0.05, L - 0.08, c + 0.04, y + 0.12, "escuro", bevel=0.015)
        _lcyl(k + "_volante", M, f, L - 0.3, c, y + 0.4, 0.27, 0.11, "v", "escuro", verts=40)
        _lcyl(k + "_aro", M, f, L - 0.3, c, y + 0.4, 0.2, 0.115, "v", "inox", verts=40)
        _lbox(k + "_coluna", M, 0.27, c - 0.035, y + 0.1, 0.37, c + 0.035, y + 0.64, "escuro", bevel=0.012)
        cx_, cz_ = M(0.32, c)
        cylinder(k + "_canote", cx_, y + 0.62, cz_, 0.022, 0.18, "inox", verts=16)
        _lbox(k + "_selim", M, 0.2, c - 0.09, y + 0.8, 0.46, c + 0.09, y + 0.86, "couro_preto", bevel=0.025)
        _lbox(k + "_mastro", M, L - 0.5, c - 0.035, y + 0.1, L - 0.42, c + 0.035, y + 1.04, "escuro", bevel=0.012)
        _lcyl(k + "_guidao", M, f, L - 0.55, c, y + 1.04, 0.016, 0.48, "v", "borracha_lona", verts=16)
        _lbox(k + "_console", M, L - 0.5, c - 0.1, y + 1.06, L - 0.38, c + 0.1, y + 1.18, "escuro", bevel=0.015)
        _lbox(k + "_visor", M, L - 0.51, c - 0.075, y + 1.08, L - 0.5, c + 0.075, y + 1.16, "visor", bevel=0)
        _lcyl(k + "_pedivela", M, f, 0.64, c, y + 0.32, 0.1, 0.2, "v", "metal_preto", verts=24)
        for v0 in (c - 0.2, c + 0.1):
            _lbox(k + "_pedal", M, 0.6, v0, y + 0.3, 0.68, v0 + 0.1, y + 0.33, "escuro", bevel=0.005)
        return True
    if k == "kettlebells":
        # Fileira de kettlebells no chão, do menor para o maior.
        along_x = (x1 - x0) >= (z1 - z0)
        L0, L1 = (x0, x1) if along_x else (z0, z1)
        dm = (z0 + z1) / 2 if along_x else (x0 + x1) / 2
        n = max(1, int((L1 - L0) / 0.3))
        yb = y + PISO_INT
        for i in range(n):
            u = L0 + (L1 - L0) * (i + 0.5) / n
            r = 0.085 + 0.045 * i / max(1, n - 1)
            px, pz = (u, dm) if along_x else (dm, u)
            yc = yb + r * 0.92
            esfera(f"{k}_{i}", px, yc, pz, r, "escuro")
            for s in (-1, 1):
                ox, oz = (s * r * 0.55, 0) if along_x else (0, s * r * 0.55)
                cylinder(f"{k}_haste{i}", px + ox, yc + r * 0.6, pz + oz, 0.015, r * 0.92, "escuro", verts=12)
            hcyl(f"{k}_alca{i}", px, yc + r * 1.5, pz, 0.017, r * 1.26, "x" if along_x else "z", "escuro")
        return True
    if k == "bola":
        rr = min(x1 - x0, z1 - z0) / 2
        esfera(k, (x0 + x1) / 2, y + PISO_INT + rr, (z0 + z1) / 2, rr, "bola")
        return True
    if k == "rack_halteres":
        along_x = (x1 - x0) >= (z1 - z0)
        L0, L1 = (x0, x1) if along_x else (z0, z1)
        D0, D1 = (z0, z1) if along_x else (x0, x1)
        for u in (L0, L1 - 0.05):
            if along_x:
                box(k + "_pe", u, y, D0, u + 0.05, y + 0.85, D1, "metal_preto")
            else:
                box(k + "_pe", D0, y, u, D1, y + 0.85, u + 0.05, "metal_preto")
        dm = (D0 + D1) / 2
        n = int((L1 - L0 - 0.2) / 0.27)
        for t, (yy, dd) in enumerate(((0.42, dm - 0.06), (0.74, dm + 0.06))):
            if along_x:
                box(k + f"_prat{t}", L0, y + yy - 0.03, dd - 0.09, L1, y + yy, dd + 0.09, "metal_preto", bevel=0.003)
            else:
                box(k + f"_prat{t}", dd - 0.09, y + yy - 0.03, L0, dd + 0.09, y + yy, L1, "metal_preto", bevel=0.003)
            for i in range(n):
                u = L0 + 0.15 + (L1 - L0 - 0.3) * (i + 0.5) / n
                r = 0.045 + 0.02 * (i / max(1, n - 1)) * (1 if t == 0 else 0.6)
                cy = y + yy + r
                eixo = "z" if along_x else "x"
                px, pz = (u, dd) if along_x else (dd, u)
                hcyl(k + f"_cabo{t}_{i}", px, cy, pz, 0.014, 0.3, eixo, "inox")
                for s in (-1, 1):
                    ox, oz = (0, s * 0.12) if along_x else (s * 0.12, 0)
                    hcyl(k + f"_peso{t}_{i}", px + ox, cy, pz + oz, r, 0.06, eixo, "escuro")
        return True
    if k == "banco_supino":
        along_z = (z1 - z0) >= (x1 - x0)
        if along_z:
            box(k + "_estofado", x0 + 0.02, y + 0.38, z0, x1 - 0.02, y + 0.46, z1, "couro_preto", bevel=0.025)
            box(k + "_viga", (x0 + x1) / 2 - 0.04, y + 0.08, z0 + 0.1, (x0 + x1) / 2 + 0.04, y + 0.38, z1 - 0.1, "metal_preto")
            for zz in (z0 + 0.08, z1 - 0.14):
                box(k + "_pe", x0 - 0.06, y, zz, x1 + 0.06, y + 0.08, zz + 0.06, "metal_preto")
        else:
            box(k + "_estofado", x0, y + 0.38, z0 + 0.02, x1, y + 0.46, z1 - 0.02, "couro_preto", bevel=0.025)
            box(k + "_viga", x0 + 0.1, y + 0.08, (z0 + z1) / 2 - 0.04, x1 - 0.1, y + 0.38, (z0 + z1) / 2 + 0.04, "metal_preto")
            for xx in (x0 + 0.08, x1 - 0.14):
                box(k + "_pe", xx, y, z0 - 0.06, xx + 0.06, y + 0.08, z1 + 0.06, "metal_preto")
        return True
    if k == "colchonete":
        # Sobre o piso (antes começava em y, coplanar com o piso de 12 mm, e saía como um retângulo preto).
        box(k, x0, y + PISO_INT, z0, x1, y + PISO_INT + 0.015, z1, p.get("mat") or "almofada_oliva", bevel=0.005)
        return True
    if k == "aparador":
        box(k + "_rodape", x0 + 0.04, y, z0 + 0.04, x1 - 0.04, y + 0.12, z1 - 0.04, "escuro")
        box(k + "_corpo", x0, y + 0.12, z0, x1, y + h, z1, "freijo", bevel=0.004)
        return True
    return False


# ------------------------------------------------------------------ montagem
def build(d):
    y0 = d["y0"]
    A.CEIL_H[0] = d["peDireito"]
    # Torre (o que a cena não refaz) e as quadras/cidade.
    by = {}
    for bx in d["torre"]:
        key = (bx.get("col") or "torre", bx["m"])
        by.setdefault(key, []).append([bx["x0"], bx["y0"], bx["z0"], bx["x1"], bx["y1"], bx["z1"]])
    mm = {"vidro": "vidro_vizinho", "guarda": "guarda", "madeira": "brise", "laje": "laje", "concreto": "concreto", "caixilho": "caixilho", "agua": "agua"}
    for (c, m), boxes in by.items():
        boxes_obj(f"torre_{c}_{m}", boxes, mm.get(m, "concreto"), c)
    ent, arv = [], []
    for bx in d["entorno"]:
        p, q = b(bx["x0"], bx["y0"], bx["z0"]), b(bx["x1"], bx["y1"], bx["z1"])
        if bx["m"] == "arvore":
            arv.append(((p.x + q.x) / 2, (p.y + q.y) / 2))
        else:
            ent.append((min(p.x, q.x), min(p.y, q.y), min(p.z, q.z), max(p.x, q.x), max(p.y, q.y), max(p.z, q.z), bx["m"]))
    stats = cidade.build_city(bpy.context.scene, ent, col("entorno"), tower_half=tuple(d["torreMeia"]), arvores_hero=arv)
    # Arquitetura da cena, uma malha por (coleção, material). Caixas em coordenadas absolutas.
    grp = {}
    for c in d["caixas"]:
        key = (c.get("col") or "arquitetura", c["m"])
        grp.setdefault(key, []).append([c["x0"], c["y0"], c["z0"], c["x1"], c["y1"], c["z1"]])
    for (cl, m), boxes in grp.items():
        boxes_obj(f"{cl}_{m}", boxes, m, cl)
    # Móveis.
    log = []
    for p in d["pecas"]:
        if p["tipo"] == "asset":
            A.place_asset(p, y0, log)
        else:
            if not proc_comum(p, y0, d):
                A.proc_piece(p, y0, d)
            log.append({"proc": p["proc"], "nota": p.get("nota", "")})
    log.append({"cidade": stats})
    return log


# ------------------------------------------------------------------ luz
def _spot(scene, x, z, w, teto, nome, disco=True):
    A._luz(scene, nome, "SPOT", b(x, teto - 0.02, z), w, 0.03)
    if disco:
        cylinder(nome + "_disco", x, teto - 0.006, z, 0.035, 0.005, "led", "mobiliario", verts=24)


def _portais(scene, d):
    for i, L in enumerate(d["vidros"]):
        if L["hi"] - L["lo"] < 0.3:
            continue
        yb, yt = L.get("y0", d["y0"]), L.get("y1", d["y0"] + d["peDireito"])
        a = bpy.data.lights.new(f"portal_{i}", type="AREA")
        a.shape = "RECTANGLE"
        a.size = L["hi"] - L["lo"]
        a.size_y = yt - yb
        a.cycles.is_portal = True
        po = bpy.data.objects.new(f"portal_{i}", a)
        mid = (L["lo"] + L["hi"]) / 2
        inward = L["inward"]
        if L["h"]:
            po.location = b(mid, (yb + yt) / 2, L["c"] + inward * 0.03)
            normal = b(0, 0, inward)
        else:
            po.location = b(L["c"] + inward * 0.03, (yb + yt) / 2, mid)
            normal = b(inward, 0, 0)
        po.rotation_euler = (-normal).to_track_quat("Z", "Y").to_euler()
        scene.collection.objects.link(po)


def _sol(scene, direcao, forca, cor):
    s = bpy.data.lights.new("sol", type="SUN")
    s.energy = forca
    s.angle = math.radians(0.6)
    s.color = cor
    o = bpy.data.objects.new("sol", s)
    o.rotation_euler = direcao.to_track_quat("Z", "Y").to_euler()
    scene.collection.objects.link(o)


def _pendentes(scene, d, w=22.0):
    y0 = d["y0"]
    for k, p in enumerate(d["pecas"]):
        if p.get("proc") == "pendente" or p.get("id") == "pendente_papel":
            r = p["r"]
            A._luz(scene, f"pendente_{k}", "POINT", b((r[0] + r[2]) / 2, y0 + p.get("y", 0.0) - 0.03, (r[1] + r[3]) / 2), w, 0.08)


def luz_terreo(scene, d):
    sd = d["sol"]
    sol_b = b(sd[0], sd[1], sd[2]).normalized()
    cidade.setup_sky(scene, tuple(sol_b), d["alturaOlho"], A.CEU_FORCA, 0.6)
    _sol(scene, sol_b, A.SOL_FORCA, (1.0, 0.95, 0.88))
    for a in d["ambientes"]:
        for i, r in enumerate(a["rects"]):
            w, dd = r[2] - r[0], r[3] - r[1]
            al = bpy.data.lights.new(f"forro_{a['id']}_{i}", type="AREA")
            al.shape = "RECTANGLE"
            al.size, al.size_y = w * 0.7, dd * 0.7
            al.energy = FILL_TERREO * w * dd * (1.3 if a["id"] == "academia" else 1.0)  # piso de borracha escuro (+ perfis)
            al.color = (1.0, 0.9, 0.78)
            ob = bpy.data.objects.new(f"forro_{a['id']}_{i}", al)
            ob.location = b((r[0] + r[2]) / 2, d["y0"] + a["forro"] - 0.04, (r[1] + r[3]) / 2)
            ob.visible_camera = False
            ob.visible_glossy = False
            scene.collection.objects.link(ob)
    # Pendentes do salão e do hall acesos (decorado de stand: luz quente mesmo de dia, como na foto de referência).
    _pendentes(scene, d, 18.0)
    _perfis_academia(scene, d)
    _portais(scene, d)


PERFIL_Y = 3.2  # altura dos perfis suspensos da academia (pé-direito duplo: pendurados, não no forro)
PERFIL_W_M = 9.0  # W por metro de perfil


def _perfis_academia(scene, d):
    """Linhas de LED suspensas por cabos, no sentido longo de cada retângulo da academia (o forro a 5 m ficava um plano
    marrom vazio, sem nenhuma fonte de luz à vista). A fita aparece (material led); a luz real é uma área estreita."""
    y0 = d["y0"]
    for a in d["ambientes"]:
        if a["id"] != "academia":
            continue
        forro = y0 + a["forro"]
        yl = y0 + PERFIL_Y
        for i, r in enumerate(a["rects"]):
            ao_x = (r[2] - r[0]) >= (r[3] - r[1])
            lo, hi = (r[0], r[2]) if ao_x else (r[1], r[3])
            c0, c1 = (r[1], r[3]) if ao_x else (r[0], r[2])
            for j, c in enumerate(A._pontos(c0, c1, 1.5, 0.8)):
                a0, a1 = lo + 0.6, hi - 0.6
                nm = f"perfil_{i}_{j}"

                def rect(u0, u1, w0, w1):
                    return (u0, c + w0, u1, c + w1) if ao_x else (c + w0, u0, c + w1, u1)

                px0, pz0, px1, pz1 = rect(a0, a1, -0.03, 0.03)
                box(nm, px0, yl, pz0, px1, yl + 0.07, pz1, "metal_preto", bevel=0.004)
                lx0, lz0, lx1, lz1 = rect(a0 + 0.01, a1 - 0.01, -0.022, 0.022)
                box(nm + "_led", lx0, yl - 0.004, lz0, lx1, yl + 0.001, lz1, "led", bevel=0)
                for u in (a0 + 0.35, a1 - 0.35):
                    cx_, cz_ = (u, c) if ao_x else (c, u)
                    cylinder(nm + "_cabo", cx_, yl + 0.07, cz_, 0.0025, forro - yl - 0.07, "escuro", verts=8)
                comp = a1 - a0
                L = A._luz(scene, nm, "AREA", b((a0 + a1) / 2 if ao_x else c, yl - 0.01, c if ao_x else (a0 + a1) / 2),
                           PERFIL_W_M * comp, area=(comp, 0.04) if ao_x else (0.04, comp))
                L.visible_camera = False
                L.visible_glossy = False


def luz_rooftop(scene, d, noite):
    y0, cob = d["y0"], d["cobertura"]
    if noite:
        az, el = (math.radians(v) for v in A.SOL_NOITE)
        sol_n = b(math.sin(az) * math.cos(el), math.sin(el), math.cos(az) * math.cos(el)).normalized()
        cidade.setup_sky(scene, tuple(sol_n), y0 + d["alturaOlho"], A.CEU_NOITE_FORCA, 0.6)
    else:
        sd = d["sol"]
        sol_b = b(sd[0], sd[1], sd[2]).normalized()
        cidade.setup_sky(scene, tuple(sol_b), y0 + d["alturaOlho"], CEU_FIM_TARDE, 1.3)  # mais aerossol: horizonte quente
        _sol(scene, sol_b, SOL_FIM_TARDE_FORCA, SOL_FIM_TARDE)
    k = 1.0 if noite else 0.45  # no fim de tarde as luzes já estão acesas, mais fracas
    # Pavilhão: spots no forro, pendentes sobre o bar, preenchimento suave.
    V = d["pavilhao"]
    teto = y0 + d["peDireito"]
    n = 0
    for x in A._pontos(V[0], V[2], 2.0, 0.9):
        for z in A._pontos(V[1], V[3], 2.0, 0.9):
            _spot(scene, x, z, 12.0 * k, teto, f"spot_pav_{n}")
            n += 1
    _pendentes(scene, d, 22.0 * k)
    w, dd = V[2] - V[0], V[3] - V[1]
    al = A._luz(scene, "rebote_pav", "AREA", b((V[0] + V[2]) / 2, teto - 0.04, (V[1] + V[3]) / 2), 1.2 * w * dd * k, area=(w * 0.7, dd * 0.7))
    al.visible_camera = False
    al.visible_glossy = False
    # Piscina: luzes sob a água na parede sul, frias.
    ag = d["piscina"]["agua"]
    fundo = d["piscina"]["fundo"]
    for i, x in enumerate(A._pontos(ag[0], ag[2], 3.0, 1.2)):
        L = A._luz(scene, f"piscina_{i}", "POINT", b(x, fundo + 0.8, ag[1] + 0.12), 45.0 * k, 0.06)
        L.data.color = FRIO
    if noite:
        # Spots sob a cobertura flutuante, fora do pavilhão.
        for x in A._pontos(-13.5, 13.5, 3.2, 1.0):
            for z in A._pontos(-8.5, 8.5, 3.2, 1.0):
                if V[0] - 0.3 < x < V[2] + 0.3 and V[1] - 0.3 < z < V[3] + 0.3:
                    continue
                _spot(scene, x, z, 30.0, cob, f"spot_cob_{n}")
                n += 1
        # Balizadores nos vasos (luz de baixo para cima nas agaves).
        for j, p in enumerate(d["pecas"]):
            if p.get("id") == "agave_vaso":
                r = p["r"]
                A._luz(scene, f"baliza_{j}", "POINT", b((r[0] + r[2]) / 2, y0 + 0.08, (r[1] + r[3]) / 2 - 0.35), 6.0, 0.03)
    print(f"[comum] rooftop {'noite' if noite else 'fim de tarde'}: {n} spots, luzes da piscina e dos pendentes")


# ------------------------------------------------------------------ main
def main():
    args = A.parse_args()
    with open(args["in"], encoding="utf-8") as fh:
        d = json.load(fh)
    out = args["out"]
    modo = args.get("modo", "preview")
    hora = args.get("hora", "dia")
    pav = d["pavimento"]
    noite = hora == "noite"
    cidade.NOITE[0] = noite
    cidade.ARVORE_DETALHE[0] = pav == "terreo"  # jardim a poucos metros do vidro
    # Pendentes de papel acesos (material emissivo) no rooftop também no fim de tarde e no térreo de dia.
    A.NOITE[0] = True
    samples = int(args.get("samples", "48" if modo == "preview" else ("24" if noite else "16")))
    res = int(args.get("res", "1536" if modo == "preview" else "8192"))
    force = args.get("force") == "true"
    nos = [n for n in d["nos"] if hora in n["horas"] and ("nos" not in args or n["id"] in args["nos"].split(","))]
    if not nos and args.get("planta") != "true":
        print(f"[comum] {pav}: nenhum nó com hora {hora}")
        return

    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene = bpy.context.scene
    device = A.setup_device(scene)
    t0 = time.time()
    materiais()
    if pav == "rooftop":
        luz_rooftop(scene, d, noite)
    else:
        luz_terreo(scene, d)
    log = build(d)
    A.setup_render(scene, samples, res)
    scene.view_settings.exposure = (EXPOSICAO_NOITE if noite else EXPOSICAO)[pav]
    print(f"[comum] Blender {bpy.app.version_string}, {device}; {pav} montado em {time.time() - t0:.1f} s; {len(log)} peças; provisórias: {d['provisorias']}")
    os.makedirs(out, exist_ok=True)
    with open(os.path.join(out, f"pecas_{pav}_{modo}.json"), "w", encoding="utf-8") as fh:
        json.dump(log, fh, ensure_ascii=False, indent=1)
    if "blend" in args:
        bpy.ops.wm.save_as_mainfile(filepath=os.path.abspath(args["blend"]))

    tpath = os.path.join(out, f"tempos_{modo}.json")
    try:
        with open(tpath, encoding="utf-8") as fh:
            tempos = json.load(fh).get("segundos", {})
    except Exception:
        tempos = {}
    sufixo = f"{hora}_unica" + ("_preview" if modo == "preview" else "")
    cam = A.pano_camera(scene)
    for n in nos:
        path = os.path.join(out, n["id"], f"{sufixo}.png")
        if os.path.exists(path) and not force:
            print(f"[comum] {n['id']}: já existe, pulando")
            continue
        x, z = n["pos"]
        cam.location = b(x, d["y0"] + d["alturaOlho"], z)
        cam.rotation_euler = (math.pi / 2, 0, 0)  # centro da imagem = norte
        t1 = time.time()
        A.render_to(scene, path)
        seg = round(time.time() - t1)
        tempos[f"{n['id']}/{sufixo}"] = seg
        print(f"[comum] {n['id']}: {seg} s → {path}")
        with open(tpath, "w", encoding="utf-8") as fh:
            json.dump({"blender": bpy.app.version_string, "device": device, "samples": samples, "res": res, "segundos": tempos}, fh)

    if args.get("planta") == "true":
        path = os.path.join(out, f"planta_{pav}_{sufixo}.png")
        if force or not os.path.exists(path):
            for o in col("acima").objects:
                o.visible_camera = False
                o.visible_shadow = False
                o.visible_diffuse = False
                o.visible_glossy = False
            for o in scene.objects:
                if o.type == "LIGHT" and o.name.startswith("forro_"):
                    o.hide_render = True
            cd = bpy.data.cameras.new("topo")
            cd.type = "ORTHO"
            cd.ortho_scale = 30.0
            top = bpy.data.objects.new("topo", cd)
            scene.collection.objects.link(top)
            top.location = b(0, d["y0"] + 2.4, 0)
            top.rotation_euler = (0, 0, 0)
            scene.camera = top
            scene.render.resolution_x = 1800
            scene.render.resolution_y = int(1800 * 20 / 30)
            A.render_to(scene, path)
            print(f"[comum] planta → {path}")


if __name__ == "__main__":
    main()

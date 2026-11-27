"""
Monta o apartamento no Blender a partir de bake/apartamento-<tip>.json (tools/blender/export-apartment.ts) e renderiza
os panoramas equirretangulares dos nós do tour (Cycles). Chamado por tools/blender/panos.mjs:

    blender -b --factory-startup -noaudio -P tools/blender/build_apartment.py -- \
        --in=bake/apartamento-3q.json --out=panos-src/3q --modo=preview [--nos=living,suite] [--samples=48] \
        [--res=1536] [--planta] [--force] [--blend=bake/apartamento-3q.blend]

Retomada: cada panorama é gravado num .tmp e renomeado no fim; os que já existem são pulados (--force refaz).
Eixos: o JSON vem nos eixos da torre (x leste, y cima, z norte); b() converte para o Blender (x, z, y): leste = +X,
norte = +Y. (O bake da torre usa (x, -z, y), que espelha o mundo; no hero ninguém percebe, mas no interior o panorama
sairia espelhado em relação à planta e ao minimapa.) Câmera do panorama olhando para o NORTE no centro da imagem
(yawPlanta = 0 no tour).
"""
import bpy
import bmesh
import json
import math
import os
import sys
import time
from mathutils import Color, Matrix, Vector

try:
    sys.stdout.reconfigure(line_buffering=True)  # o log do lote mostra cada nó na hora, não só no fim da etapa
except Exception:
    pass
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import cidade  # noqa: E402  (vista pela janela: céu físico + cidade procedural, M-9)

EXPOSICAO = 1.1  # interior de dia com a luz entrando pelas janelas (AgX)
CEU_FORCA = 0.1  # céu físico do Blender (horizonte ≈ 13× mais claro que este fator): mesma luz de janela da M-8
SOL_FORCA = 4.2
HDRI_FORCA = 1.0  # só no teste da D3
FILL_W_M2 = 4.0  # preenchimento no forro (W por m² de ambiente)
# Noite (M-10, --hora=noite): hora azul lá fora (sol abaixo do horizonte, a oeste), interior com as luzes do decorado.
NOITE = [False]
EXPOSICAO_NOITE = 1.1
CEU_NOITE_FORCA = 0.55
SOL_NOITE = (-62.0, -4.5)  # azimute a partir do norte (negativo = oeste), elevação (graus)
FILL_NOITE = 0.07  # fração do preenchimento de dia que fica à noite (rebote das luzes, sem cantos pretos)
QUENTE = (1.0, 0.76, 0.52)  # ≈ 2700 K
SPOT_W = {"social": 9.0, "circulacao": 7.0, "servico": 7.0, "intimo": 6.0, "banho": 7.0}
ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))


def parse_args():
    argv = sys.argv[sys.argv.index("--") + 1 :] if "--" in sys.argv else []
    out = {}
    for a in argv:
        k, _, v = a.lstrip("-").partition("=")
        out[k] = v or "true"
    return out


def b(x, y, z):
    return Vector((x, z, y))


def lin(hexstr):
    h = hexstr.lstrip("#")
    c = Color()
    c.r, c.g, c.b = (int(h[k : k + 2], 16) / 255 for k in (0, 2, 4))
    c = c.from_srgb_to_scene_linear()
    return (c.r, c.g, c.b, 1.0)


def use_nodes(idblock):
    try:
        idblock.use_nodes = True
    except Exception:
        pass
    return idblock.node_tree


# ------------------------------------------------------------------ materiais
MATS = {}
TEX = os.path.join(ROOT, "assets", "raw", "polyhaven")
# Textura do Poly Haven + tamanho real de uma repetição (m). Projeção em caixa pelas coordenadas do objeto (= metros).
# 3º campo: tingimento (multiplica) ou, com "=", cor sólida no lugar do albedo (só relevo e rugosidade da textura).
TEXTURAS = {
    "piso_madeira": ("laminate_floor_02", 2.0, None),
    "deck": ("wood_floor_deck", 2.0, "+1.0"),
    "freijo": ("oak_veneer_01", 1.4, None),
    "teca": ("oak_veneer_01", 1.4, "#8a5a36"),
    "linho": ("rough_linen", 0.7, "=#e6dfd2"),
    "boucle": ("wool_boucle", 0.6, "=#e9e2d5"),
    "tapete": ("wool_boucle", 0.45, "=#94877a"),
    "jersey": ("cotton_jersey", 0.6, "=#f2eee8"),
    "felpa": ("terry_cloth", 0.4, "=#efe9df"),
    "tricot": ("knitted_fleece", 0.6, "=#cdbfa9"),
    "almofada": ("rough_linen", 0.5, "=#b47a56"),
    "almofada_oliva": ("rough_linen", 0.5, "=#8b8a62"),
}
CORES = {
    "pintura": ("#ece6dc", 0.85, 0.0),
    "teto": ("#f2efea", 0.9, 0.0),
    "laca_branca": ("#efece6", 0.35, 0.0),
    "ceramica": ("#f4f3f0", 0.12, 0.0),
    "metal_preto": ("#1c1c1c", 0.35, 1.0),
    "inox": ("#b8b8b4", 0.25, 1.0),
    "vidro_preto": ("#0b0b0c", 0.05, 0.0),
    "escuro": ("#141414", 0.6, 0.0),
    "concreto": ("#efe9de", 0.8, 0.0),
    "laje": ("#efe9de", 0.8, 0.0),
    "brise": ("#94603b", 0.6, 0.0),
    "caixilho": ("#2a2a2a", 0.4, 0.8),
    "quadra": ("#b3a998", 0.9, 0.0),
    "arvore": ("#4f5a3a", 0.9, 0.0),
    "chao": ("#8d877c", 1.0, 0.0),
    "agua": ("#4d8ea6", 0.05, 0.0),
    "pedra_cinza": ("#8f8a83", 0.7, 0.0),
    "papel": ("#f6f1e6", 0.8, 0.0),
}


def principled(name):
    m = bpy.data.materials.new(name)
    nt = use_nodes(m)
    bsdf = nt.nodes.get("Principled BSDF")
    return m, nt, bsdf


def mat(name):
    if name in MATS:
        return MATS[name]
    if name in TEXTURAS:
        slug, tile, tint = TEXTURAS[name]
        m, nt, bsdf = principled(name)
        tc = nt.nodes.new("ShaderNodeTexCoord")
        mp = nt.nodes.new("ShaderNodeMapping")
        mp.inputs["Scale"].default_value = (1 / tile, 1 / tile, 1 / tile)
        nt.links.new(tc.outputs["Object"], mp.inputs["Vector"])

        def img(file, data):
            t = nt.nodes.new("ShaderNodeTexImage")
            t.image = bpy.data.images.load(os.path.join(TEX, slug, file), check_existing=True)
            if data:
                t.image.colorspace_settings.name = "Non-Color"
            t.projection = "BOX"
            t.projection_blend = 0.25
            nt.links.new(mp.outputs["Vector"], t.inputs["Vector"])
            return t

        alb = img("albedo.jpg", False)
        if tint and tint.startswith("="):
            bsdf.inputs["Base Color"].default_value = lin(tint[1:])
        elif tint and tint.startswith("+"):
            hs = nt.nodes.new("ShaderNodeHueSaturation")
            hs.inputs["Value"].default_value = float(tint[1:])
            hs.inputs["Saturation"].default_value = 0.6
            nt.links.new(alb.outputs["Color"], hs.inputs["Color"])
            nt.links.new(hs.outputs["Color"], bsdf.inputs["Base Color"])
        elif tint:
            mix = nt.nodes.new("ShaderNodeMix")
            mix.data_type = "RGBA"
            mix.blend_type = "MULTIPLY" if name != "teca" else "OVERLAY"
            mix.inputs["Factor"].default_value = 0.85
            nt.links.new(alb.outputs["Color"], mix.inputs["A"])
            mix.inputs["B"].default_value = lin(tint)
            nt.links.new(mix.outputs["Result"], bsdf.inputs["Base Color"])
        else:
            nt.links.new(alb.outputs["Color"], bsdf.inputs["Base Color"])
        orm = img("orm.jpg", True)
        sep = nt.nodes.new("ShaderNodeSeparateColor")
        nt.links.new(orm.outputs["Color"], sep.inputs["Color"])
        nt.links.new(sep.outputs["Green"], bsdf.inputs["Roughness"])
        nor = img("normal.jpg", True)
        nm = nt.nodes.new("ShaderNodeNormalMap")
        nm.inputs["Strength"].default_value = 0.6
        nt.links.new(nor.outputs["Color"], nm.inputs["Color"])
        nt.links.new(nm.outputs["Normal"], bsdf.inputs["Normal"])
        if name in ("linho", "boucle", "jersey", "felpa", "tricot", "almofada", "almofada_oliva"):
            bsdf.inputs["Sheen Weight"].default_value = 0.4
        MATS[name] = m
        return m
    if name in ("vidro", "vidro_vizinho", "espelho", "vidro_box", "voil", "guarda"):
        m, nt, bsdf = principled(name)
        if name == "espelho":
            bsdf.inputs["Base Color"].default_value = (0.9, 0.9, 0.9, 1)
            bsdf.inputs["Metallic"].default_value = 1.0
            bsdf.inputs["Roughness"].default_value = 0.02
        elif name == "vidro_vizinho":
            bsdf.inputs["Base Color"].default_value = lin("#2f3e47")
            bsdf.inputs["Roughness"].default_value = 0.04
            bsdf.inputs["Specular IOR Level"].default_value = 0.8
        elif name == "voil":
            bsdf.inputs["Base Color"].default_value = lin("#f5f1ea")
            bsdf.inputs["Roughness"].default_value = 0.9
            bsdf.inputs["Transmission Weight"].default_value = 0.0
            bsdf.inputs["Alpha"].default_value = 0.55
            bsdf.inputs["Subsurface Weight"].default_value = 0.0
            # Translúcido: deixa a luz passar difusa.
            tr = nt.nodes.new("ShaderNodeBsdfTranslucent")
            tr.inputs["Color"].default_value = lin("#fbf6ec")
            mix = nt.nodes.new("ShaderNodeMixShader")
            mix.inputs["Fac"].default_value = 0.5
            out = nt.nodes.get("Material Output")
            nt.links.new(bsdf.outputs["BSDF"], mix.inputs[1])
            nt.links.new(tr.outputs["BSDF"], mix.inputs[2])
            nt.links.new(mix.outputs["Shader"], out.inputs["Surface"])
        else:
            bsdf.inputs["Base Color"].default_value = (1, 1, 1, 1) if name != "guarda" else lin("#dfeef0")
            bsdf.inputs["Roughness"].default_value = 0.0
            bsdf.inputs["Transmission Weight"].default_value = 1.0
            bsdf.inputs["IOR"].default_value = 1.45
        MATS[name] = m
        return m
    if name == "marmore":
        # Mármore contínuo (o marble_01 mostrava juntas de placa; tampo real é peça única). Textura 3D nas coordenadas
        # do objeto = metros do mundo: o veio continua do tampo para as laterais da ilha.
        m, nt, bsdf = principled(name)
        tc = nt.nodes.new("ShaderNodeTexCoord")
        wv = nt.nodes.new("ShaderNodeTexWave")
        wv.wave_type = "BANDS"
        wv.inputs["Scale"].default_value = 0.9
        wv.inputs["Distortion"].default_value = 7.0
        wv.inputs["Detail"].default_value = 5.0
        wv.inputs["Detail Scale"].default_value = 1.4
        nt.links.new(tc.outputs["Object"], wv.inputs["Vector"])
        cr = nt.nodes.new("ShaderNodeValToRGB")
        cr.color_ramp.elements[0].position = 0.0
        cr.color_ramp.elements[0].color = lin("#8f8a83")
        cr.color_ramp.elements[1].position = 0.12
        cr.color_ramp.elements[1].color = lin("#ebe8e3")
        nt.links.new(wv.outputs["Fac"], cr.inputs["Fac"])
        nz = nt.nodes.new("ShaderNodeTexNoise")
        nz.inputs["Scale"].default_value = 6.0
        nt.links.new(tc.outputs["Object"], nz.inputs["Vector"])
        mx = nt.nodes.new("ShaderNodeMix")
        mx.data_type = "RGBA"
        mx.blend_type = "MULTIPLY"
        mx.inputs["Factor"].default_value = 0.08
        nt.links.new(cr.outputs["Color"], mx.inputs["A"])
        nt.links.new(nz.outputs["Color"], mx.inputs["B"])
        nt.links.new(mx.outputs["Result"], bsdf.inputs["Base Color"])
        bsdf.inputs["Roughness"].default_value = 0.14
        MATS[name] = m
        return m
    if name in ("papel_aceso", "led"):
        # Noite: cúpula de papel acesa (luz difusa, amostrada como luz) e o disco/fita de LED (só aparece; a luz real é
        # a lâmpada ao lado, então não entra na amostragem).
        m, nt, bsdf = principled(name)
        bsdf.inputs["Base Color"].default_value = lin("#f6f1e6")
        bsdf.inputs["Emission Color"].default_value = (*QUENTE, 1.0)
        bsdf.inputs["Emission Strength"].default_value = 6.0 if name == "papel_aceso" else 25.0
        if name == "led":
            try:
                m.emission_sampling = "NONE"
            except Exception:
                pass
        MATS[name] = m
        return m
    if name == "tela":
        # Quadro abstrato em campos de cor (areia, terracota, oliva), sem figura: styling de decorado.
        m, nt, bsdf = principled(name)
        tc = nt.nodes.new("ShaderNodeTexCoord")
        nz = nt.nodes.new("ShaderNodeTexNoise")
        nz.inputs["Scale"].default_value = 2.2
        nz.inputs["Detail"].default_value = 1.0
        nt.links.new(tc.outputs["Object"], nz.inputs["Vector"])
        cr = nt.nodes.new("ShaderNodeValToRGB")
        cr.color_ramp.interpolation = "CONSTANT"
        cr.color_ramp.elements[0].color = lin("#e4dccd")
        cr.color_ramp.elements[1].position = 0.56
        cr.color_ramp.elements[1].color = lin("#b47a56")
        e = cr.color_ramp.elements.new(0.42)
        e.color = lin("#8b8a62")
        nt.links.new(nz.outputs["Fac"], cr.inputs["Fac"])
        nt.links.new(cr.outputs["Color"], bsdf.inputs["Base Color"])
        bsdf.inputs["Roughness"].default_value = 0.9
        MATS[name] = m
        return m
    if name == "porcelanato":
        # Porcelanato procedural: placas 120 × 60 cm, junta de 3 mm. (A textura large_grey_tiles da curadoria é pedra
        # externa envelhecida, com musgo na junta: no banho parecia castelo.) Coordenadas em metros: no piso (x, y),
        # nas paredes (x + y, z) — cada parede é paralela a um eixo, então x + y corre ao longo dela.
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
        br.offset = 0.0
        br.squash_frequency = 1
        br.inputs["Scale"].default_value = 1.0
        br.inputs["Mortar Size"].default_value = 0.003
        br.inputs["Mortar Smooth"].default_value = 0.2
        br.inputs["Bias"].default_value = 0.0
        br.inputs["Brick Width"].default_value = 1.2
        br.inputs["Row Height"].default_value = 0.6
        br.inputs["Color1"].default_value = lin("#d3cfc8")
        br.inputs["Color2"].default_value = lin("#cbc7bf")
        br.inputs["Mortar"].default_value = lin("#a9a59e")
        nt.links.new(mv.outputs[1], br.inputs["Vector"])
        nt.links.new(br.outputs["Color"], bsdf.inputs["Base Color"])
        bsdf.inputs["Roughness"].default_value = 0.28
        MATS[name] = m
        return m
    cor, rough, metal = CORES.get(name, ("#ff00ff", 0.5, 0.0))
    m, nt, bsdf = principled(name)
    bsdf.inputs["Base Color"].default_value = lin(cor)
    bsdf.inputs["Roughness"].default_value = rough
    bsdf.inputs["Metallic"].default_value = metal
    if name == "papel":
        bsdf.inputs["Subsurface Weight"].default_value = 0.3
    MATS[name] = m
    return m


# ------------------------------------------------------------------ geometria
COLS = {}


def col(name):
    if name not in COLS:
        c = bpy.data.collections.new(name)
        bpy.context.scene.collection.children.link(c)
        COLS[name] = c
    return COLS[name]


def boxes_obj(name, boxes, material, collection="arquitetura", bevel=0.0):
    """Lista de caixas [x0,y0,z0,x1,y1,z1] (eixos da torre) → um objeto."""
    if not boxes:
        return None
    bm = bmesh.new()
    for x0, y0, z0, x1, y1, z1 in boxes:
        p, q = b(x0, y0, z0), b(x1, y1, z1)
        lo, hi = Vector((min(p.x, q.x), min(p.y, q.y), min(p.z, q.z))), Vector((max(p.x, q.x), max(p.y, q.y), max(p.z, q.z)))
        vs = [bm.verts.new((x, y, z)) for x in (lo.x, hi.x) for y in (lo.y, hi.y) for z in (lo.z, hi.z)]
        for f in ((0, 1, 3, 2), (4, 6, 7, 5), (0, 4, 5, 1), (2, 3, 7, 6), (0, 2, 6, 4), (1, 5, 7, 3)):
            bm.faces.new([vs[i] for i in f])
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    me = bpy.data.meshes.new(name)
    bm.to_mesh(me)
    bm.free()
    me.materials.append(mat(material))
    o = bpy.data.objects.new(name, me)
    col(collection).objects.link(o)
    if bevel > 0:
        mod = o.modifiers.new("bevel", "BEVEL")
        mod.width = bevel
        mod.segments = 2
        mod.limit_method = "ANGLE"
    return o


def box(name, x0, y0, z0, x1, y1, z1, material, collection="mobiliario", bevel=0.006):
    return boxes_obj(name, [[x0, y0, z0, x1, y1, z1]], material, collection, bevel)


def cylinder(name, cx, y0, cz, r, h, material, collection="mobiliario", verts=32, scale_z=1.0):
    bm = bmesh.new()
    bmesh.ops.create_cone(bm, cap_ends=True, segments=verts, radius1=r, radius2=r, depth=h)
    me = bpy.data.meshes.new(name)
    bm.to_mesh(me)
    bm.free()
    me.materials.append(mat(material))
    o = bpy.data.objects.new(name, me)
    o.location = b(cx, y0 + h / 2, cz)
    o.scale = (1, scale_z, 1)
    col(collection).objects.link(o)
    return o


def ellipsoid(name, cx, y, cz, rx, ry, rz, material, collection="mobiliario"):
    bm = bmesh.new()
    bmesh.ops.create_uvsphere(bm, u_segments=32, v_segments=16, radius=1.0)
    me = bpy.data.meshes.new(name)
    bm.to_mesh(me)
    bm.free()
    for p in me.polygons:
        p.use_smooth = True
    me.materials.append(mat(material))
    o = bpy.data.objects.new(name, me)
    o.location = b(cx, y, cz)
    o.scale = (rx, rz, ry)
    col(collection).objects.link(o)
    return o


def wave_strip(name, line, y0, y1, offset, amp, period, material, collection="mobiliario"):
    """Faixa ondulada (cortina) ao longo de uma linha de fachada, afastada `offset` do vidro para dentro."""
    h, c, lo, hi = line["h"], line["c"], line["lo"], line["hi"]
    n = max(4, int((hi - lo) / (period / 8)))
    bm = bmesh.new()
    rows = []
    for yy in (y0, y1):
        row = []
        for i in range(n + 1):
            t = lo + (hi - lo) * i / n
            w = offset + amp * math.sin((t - lo) / period * 2 * math.pi)
            x, z = (t, c + w) if h else (c + w, t)
            row.append(bm.verts.new(b(x, yy, z)))
        rows.append(row)
    for i in range(n):
        bm.faces.new((rows[0][i], rows[0][i + 1], rows[1][i + 1], rows[1][i]))
    me = bpy.data.meshes.new(name)
    bm.to_mesh(me)
    bm.free()
    for p in me.polygons:
        p.use_smooth = True
    me.materials.append(mat(material))
    o = bpy.data.objects.new(name, me)
    col(collection).objects.link(o)
    sol = o.modifiers.new("espessura", "SOLIDIFY")
    sol.thickness = 0.004
    return o


# ------------------------------------------------------------------ assets importados
LIB = {}
# Correção de frente por asset (graus, somada à rotação da planta) quando o modelo não olha para +Z do glTF.
FRENTE = {"modern_coffee_table_01": 90.0}
# Troca de material de um asset inteiro (a estampa africana das almofadas do Poly Haven vira linho terracota).
RETEXTURA = {"throw_pillows_01": "almofada"}


def load_asset(aid, rel):
    if aid in LIB:
        return LIB[aid]
    c = bpy.data.collections.new("lib_" + aid)
    bpy.context.scene.collection.children.link(c)
    lc = bpy.context.view_layer.layer_collection.children[c.name]
    bpy.context.view_layer.active_layer_collection = lc
    before = set(bpy.data.objects)
    bpy.ops.import_scene.gltf(filepath=os.path.join(ROOT, rel))
    new = [o for o in bpy.data.objects if o not in before]
    for o in new:
        if o.name not in c.objects:
            for uc in list(o.users_collection):
                uc.objects.unlink(o)
            c.objects.link(o)
    if aid in RETEXTURA:
        for o in new:
            if o.type == "MESH":
                for i in range(len(o.material_slots)):
                    o.material_slots[i].material = mat(RETEXTURA[aid])
    bpy.context.view_layer.update()
    pts = [o.matrix_world @ Vector(corner) for o in new if o.type == "MESH" for corner in o.bound_box]
    lo = Vector((min(p.x for p in pts), min(p.y for p in pts), min(p.z for p in pts)))
    hi = Vector((max(p.x for p in pts), max(p.y for p in pts), max(p.z for p in pts)))
    c.instance_offset = ((lo.x + hi.x) / 2, (lo.y + hi.y) / 2, lo.z)
    bpy.context.scene.collection.children.unlink(c)
    bpy.context.view_layer.active_layer_collection = bpy.context.view_layer.layer_collection
    LIB[aid] = (c, hi - lo)
    return LIB[aid]


# glTF olha para +Z, que o importador põe em -Y no Blender = sul aqui: sem rotação o modelo "olha" para o sul.
CEIL_H = [2.7]  # pé-direito (preenchido em build)
ROT = {"s": 0.0, "n": 180.0, "l": 90.0, "o": -90.0}


def place_asset(p, y0, log):
    c, dim = load_asset(p["id"], p["arquivo"])
    deg = ROT.get(p.get("f", "n"), 0.0) + FRENTE.get(p["id"], 0.0)
    quarter = round(deg / 90) % 2 == 1
    wx, wz = (dim.y, dim.x) if quarter else (dim.x, dim.y)
    x0, z0, x1, z1 = p["r"]
    rw, rd = abs(x1 - x0), abs(z1 - z0)
    modo = p.get("modo", "fit")
    if modo == "fit":
        s = min(rw / wx, rd / wz)
    elif modo == "altura":
        s = p["alvo"] / dim.z
    else:
        s = 1.0
    e = bpy.data.objects.new(p["id"], None)
    e.instance_type = "COLLECTION"
    e.instance_collection = c
    e.location = b((x0 + x1) / 2, y0 + p.get("y", 0.0), (z0 + z1) / 2)
    e.rotation_euler = (0, 0, math.radians(deg))
    e.scale = (s, s, s)
    col("mobiliario").objects.link(e)
    if p.get("cabo"):
        topo = p.get("y", 0.0) + dim.z * s
        cylinder(p["id"] + "_cabo", (x0 + x1) / 2, y0 + topo, (z0 + z1) / 2, 0.004, max(0.01, CEIL_H[0] - topo), "escuro")
    log.append({"id": p["id"], "modo": modo, "escala": round(s, 4), "larg": round(wx * s, 2), "prof": round(wz * s, 2), "alt": round(dim.z * s, 2), "rect": [round(rw, 2), round(rd, 2)]})


# ------------------------------------------------------------------ peças procedurais
def lado_rect(r, f, prof):
    """Faixa de profundidade `prof` encostada no lado f ('n','s','l','o') do retângulo."""
    x0, z0, x1, z1 = r
    return {"n": (x0, z1 - prof, x1, z1), "s": (x0, z0, x1, z0 + prof), "l": (x1 - prof, z0, x1, z1), "o": (x0, z0, x0 + prof, z1)}[f]


def oposto(f):
    return {"n": "s", "s": "n", "l": "o", "o": "l"}[f]


def proc_piece(p, y0, d):
    x0, z0, x1, z1 = p["r"]
    y = y0 + p.get("y", 0.0)
    h = p["h"]
    k = p["proc"]
    f = p.get("f") or "s"
    nm = k
    if k == "cama":
        head = oposto(f)
        box(nm + "_base", x0, y, z0, x1, y + 0.28, z1, "freijo")
        box(nm + "_colchao", x0 + 0.03, y + 0.28, z0 + 0.03, x1 - 0.03, y + 0.5, z1 - 0.03, "jersey", bevel=0.04)
        hx0, hz0, hx1, hz1 = lado_rect((x0, z0, x1, z1), head, 0.08)
        box(nm + "_cabeceira", hx0, y, hz0, hx1, y + 1.05, hz1, "linho", bevel=0.02)
        px0, pz0, px1, pz1 = lado_rect((x0 + 0.08, z0 + 0.08, x1 - 0.08, z1 - 0.08), head, 0.45)
        box(nm + "_travesseiro", px0, y + 0.5, pz0, px1, y + 0.62, pz1, "jersey", bevel=0.05)
        fx0, fz0, fx1, fz1 = lado_rect((x0 - 0.02, z0 - 0.02, x1 + 0.02, z1 + 0.02), f, 0.45)
        box(nm + "_manta", fx0, y + 0.5, fz0, fx1, y + 0.53, fz1, p.get("mat") or "tricot", bevel=0.01)
    elif k == "sofa":
        mt = p.get("mat") or "linho"
        back = oposto(f)
        box(nm + "_base", x0, y, z0, x1, y + 0.42, z1, mt, bevel=0.03)
        bx0, bz0, bx1, bz1 = lado_rect((x0, z0, x1, z1), back, 0.22)
        box(nm + "_encosto", bx0, y + 0.42, bz0, bx1, y + h, bz1, mt, bevel=0.05)
        along_x = f in ("n", "s")
        if along_x:
            box(nm + "_braco1", x0, y + 0.42, z0, x0 + 0.18, y + 0.62, z1, mt, bevel=0.04)
            box(nm + "_braco2", x1 - 0.18, y + 0.42, z0, x1, y + 0.62, z1, mt, bevel=0.04)
        else:
            box(nm + "_braco1", x0, y + 0.42, z0, x1, y + 0.62, z0 + 0.18, mt, bevel=0.04)
            box(nm + "_braco2", x0, y + 0.42, z1 - 0.18, x1, y + 0.62, z1, mt, bevel=0.04)
    elif k in ("mesa_jantar", "mesa_externa"):
        mt = p.get("mat") or "freijo"
        box(nm + "_tampo", x0, y + h - 0.04, z0, x1, y + h, z1, mt)
        along_x = (x1 - x0) >= (z1 - z0)
        if along_x:
            for xx in (x0 + 0.25, x1 - 0.31):
                box(nm + "_pe", xx, y, z0 + 0.12, xx + 0.06, y + h - 0.04, z1 - 0.12, mt)
        else:
            for zz in (z0 + 0.25, z1 - 0.31):
                box(nm + "_pe", x0 + 0.12, y, zz, x1 - 0.12, y + h - 0.04, zz + 0.06, mt)
    elif k == "pendente":
        cx, cz = (x0 + x1) / 2, (z0 + z1) / 2
        ellipsoid(nm, cx, y + 0.2, cz, 0.22, 0.2, 0.22, "papel_aceso" if NOITE[0] else "papel")
        cylinder(nm + "_cabo", cx, y + 0.38, cz, 0.004, d["peDireito"] - (p.get("y", 0) + 0.38), "escuro")
    elif k == "tapete":
        box(nm, x0, y, z0, x1, y + h, z1, p.get("mat") or "boucle", bevel=0.008)
    elif k in ("bancada", "bancada_gourmet"):
        box(nm + "_gabinete", x0 + 0.02, y + 0.1, z0 + 0.02, x1 - 0.02, y + h - 0.03, z1 - 0.02, "freijo")
        box(nm + "_rodape", x0 + 0.08, y, z0 + 0.08, x1 - 0.08, y + 0.1, z1 - 0.08, "escuro")
        box(nm + "_tampo", x0, y + h - 0.03, z0, x1, y + h, z1, "marmore")
        if k == "bancada_gourmet":
            box(nm + "_cuba", x0 + 0.1, y + h - 0.025, (z0 + z1) / 2 - 0.25, x1 - 0.1, y + h - 0.005, (z0 + z1) / 2 + 0.25, "inox")
    elif k == "aereo":
        ax0, az0, ax1, az1 = lado_rect((x0, z0, x1, z1), f, 0.35)
        box(nm, ax0, y, az0, ax1, y + h, az1, "laca_branca")
    elif k == "bancada_banho":
        wall = f
        box(nm + "_gabinete", x0, y + 0.5, z0, x1, y + 0.8, z1, "freijo")
        box(nm + "_tampo", x0, y + 0.8, z0, x1, y + 0.83, z1, "marmore")
        cx, cz = (x0 + x1) / 2, (z0 + z1) / 2
        cylinder(nm + "_cuba", cx, y + 0.83, cz, min(x1 - x0, z1 - z0) * 0.36, 0.13, "ceramica")
        # 4 cm de espessura a partir da borda da bancada: o revestimento do banho vai até 7,5 cm do eixo da parede e,
        # com 1,5 cm, o espelho (de 5 a 6,5 cm) ficava escondido atrás do porcelanato.
        ex0, ez0, ex1, ez1 = lado_rect((x0, z0, x1, z1), wall, 0.04)
        box(nm + "_espelho", ex0, y + 1.0, ez0, ex1, y + 1.9, ez1, "espelho", bevel=0)
        tx0, tz0, tx1, tz1 = lado_rect((x0, z0, x1, z1), wall, 0.08)
        tcx, tcz = (tx0 + tx1) / 2, (tz0 + tz1) / 2
        cylinder(nm + "_torneira", tcx, y + 0.83, tcz, 0.015, 0.28, "metal_preto")
    elif k == "cuba_embutida":
        box(nm, x0 + 0.04, y - 0.015, z0 + 0.04, x1 - 0.04, y + 0.002, z1 - 0.04, "inox", bevel=0.01)
        cylinder(nm + "_torneira", (x0 + x1) / 2, y, z0 + 0.04, 0.015, 0.32, "metal_preto")
    elif k == "cooktop":
        box(nm, x0 + 0.02, y, z0 + 0.02, x1 - 0.02, y + h, z1 - 0.02, "vidro_preto", bevel=0.002)
    elif k == "ilha":
        box(nm + "_base", x0 + 0.05, y, z0 + 0.05, x1 - 0.05, y + h - 0.04, z1 - 0.05, "freijo")
        box(nm + "_tampo", x0 - 0.05, y + h - 0.04, z0 - 0.15, x1 + 0.05, y + h, z1 + 0.15, "marmore")
        box(nm + "_lateral1", x0 - 0.05, y, z0 - 0.15, x0 - 0.01, y + h - 0.04, z1 + 0.15, "marmore")
        box(nm + "_lateral2", x1 + 0.01, y, z0 - 0.15, x1 + 0.05, y + h - 0.04, z1 + 0.15, "marmore")
    elif k == "armario":
        box(nm, x0, y, z0, x1, y + h, z1, "freijo", bevel=0.003)
    elif k == "maquina":
        box(nm, x0 + 0.02, y, z0 + 0.02, x1 - 0.02, y + h, z1 - 0.02, "laca_branca")
    elif k == "prateleiras":
        for i in range(5):
            yy = y + 0.1 + i * 0.5
            box(nm + f"_p{i}", x0, yy, z0, x1, yy + 0.025, z1, "laca_branca")
    elif k == "tanque":
        box(nm, x0, y, z0, x1, y + h, z1, "ceramica")
    elif k == "box":
        cx, cz = (x0 + x1) / 2, (z0 + z1) / 2
        box(nm + "_ralo", x0 + 0.1, y + 0.001, cz - 0.03, x1 - 0.1, y + 0.004, cz + 0.03, "inox", bevel=0)
        for side in p.get("abertos", []):
            gx0, gz0, gx1, gz1 = lado_rect((x0, z0, x1, z1), side, 0.01)
            box(nm + "_vidro_" + side, gx0, y, gz0, gx1, y + h, gz1, "vidro_box", bevel=0)
            box(nm + "_perfil_" + side, gx0, y + h - 0.02, gz0, gx1, y + h, gz1, "metal_preto", bevel=0)
        wall = p.get("parede", "n")
        sx0, sz0, sx1, sz1 = lado_rect((x0, z0, x1, z1), wall, 0.3)
        cylinder(nm + "_chuveiro", (sx0 + sx1) / 2, y + 2.05, (sz0 + sz1) / 2, 0.12, 0.01, "metal_preto")
    elif k == "vaso":
        back = oposto(f)
        bx0, bz0, bx1, bz1 = lado_rect((x0, z0, x1, z1), back, 0.02)
        box(nm + "_placa", bx0, y + 0.9, bz0, bx1, y + 1.05, bz1, "metal_preto", bevel=0.002)
        box(nm + "_louca", x0 + 0.05, y + 0.22, z0 + 0.02, x1 - 0.05, y + 0.4, z1 - 0.02, "ceramica", bevel=0.06)
    elif k == "escrivaninha":
        box(nm, x0, y + h - 0.03, z0, x1, y + h, z1, "freijo")
        # Dois painéis laterais (a mesa fica diante do vidro: não há parede para fixá-la em balanço).
        if (x1 - x0) >= (z1 - z0):
            for xx in (x0 + 0.03, x1 - 0.055):
                box(nm + "_lateral", xx, y, z0 + 0.03, xx + 0.025, y + h - 0.03, z1 - 0.03, "freijo")
        else:
            for zz in (z0 + 0.03, z1 - 0.055):
                box(nm + "_lateral", x0 + 0.03, y, zz, x1 - 0.03, y + h - 0.03, zz + 0.025, "freijo")
    elif k == "churrasqueira":
        box(nm + "_base", x0, y, z0, x1, y + h, z1, "pedra_cinza", bevel=0.004)
        front = f
        fx0, fz0, fx1, fz1 = lado_rect((x0 + 0.08, z0 + 0.08, x1 - 0.08, z1 - 0.08), front, 0.02)
        box(nm + "_boca", fx0, y + 0.45, fz0, fx1, y + 0.85, fz1, "escuro", bevel=0)
        top = d["peDireito"] + 0.0
        box(nm + "_coifa", x0 + 0.05, y + 1.75, z0 + 0.05, x1 - 0.05, y + 1.95, z1 - 0.05, "inox")
        box(nm + "_duto", x0 + 0.2, y + 1.95, z0 + 0.25, x1 - 0.2, y + top, z1 - 0.25, "inox")
    elif k == "quadro":
        # Moldura fina de freijó + tela, encostado na parede (r = faixa de 3 cm junto dela).
        box(nm + "_moldura", x0, y, z0, x1, y + h, z1, "freijo", bevel=0.003)
        ins = 0.025
        if (x1 - x0) < (z1 - z0):
            box(nm + "_tela", x0 - 0.002, y + ins, z0 + ins, x1 + 0.002, y + h - ins, z1 - ins, "tela", bevel=0)
        else:
            box(nm + "_tela", x0 + ins, y + ins, z0 - 0.002, x1 - ins, y + h - ins, z1 + 0.002, "tela", bevel=0)
    elif k == "toalha":
        for i in range(3):
            box(nm + f"_{i}", x0, y + i * 0.06, z0, x1, y + i * 0.06 + 0.055, z1, "felpa", bevel=0.02)
    else:
        print("[apto] proc desconhecida:", k)


# ------------------------------------------------------------------ montagem
def build(d, vista="cidade"):
    y0 = d["y0"]
    H = d["peDireito"]
    CEIL_H[0] = H

    # Torre (fachada, lajes, sacadas, brises) e entorno, uma malha por material. A laje de cima vai para "acima".
    by = {}
    for bx in d["torre"]:
        key = ("acima_" if bx["y0"] >= y0 + H - 0.05 else "") + bx["m"]
        by.setdefault(key, []).append([bx["x0"], bx["y0"], bx["z0"], bx["x1"], bx["y1"], bx["z1"]])
    mm = {"vidro": "vidro_vizinho", "guarda": "guarda", "madeira": "brise", "laje": "laje", "concreto": "concreto", "caixilho": "caixilho", "agua": "agua"}
    for key, boxes in by.items():
        m = key.replace("acima_", "")
        boxes_obj("torre_" + key, boxes, mm.get(m, "concreto"), "acima" if key.startswith("acima_") else "torre")
    # Vista pela janela (D3, M-9): cidade procedural em volta das quadras do hero; no teste "hdri" a foto é o fundo.
    stats = {}
    if vista == "cidade":
        ent, arv = [], []
        for bx in d["entorno"]:
            p, q = b(bx["x0"], bx["y0"], bx["z0"]), b(bx["x1"], bx["y1"], bx["z1"])
            if bx["m"] == "arvore":
                arv.append(((p.x + q.x) / 2, (p.y + q.y) / 2))
            else:
                ent.append((min(p.x, q.x), min(p.y, q.y), min(p.z, q.z), max(p.x, q.x), max(p.y, q.y), max(p.z, q.z), bx["m"]))
        stats = cidade.build_city(bpy.context.scene, ent, col("entorno"), tower_half=tuple(d["torreMeia"]), arvores_hero=arv)

    # Pisos e forros por ambiente.
    piso = {"social": "piso_madeira", "intimo": "piso_madeira", "circulacao": "piso_madeira", "banho": "porcelanato", "servico": "porcelanato"}
    for a in d["ambientes"]:
        for i, r in enumerate(a["rects"]):
            boxes_obj(f"piso_{a['id']}_{i}", [[r[0], y0, r[1], r[2], y0 + 0.012, r[3]]], piso[a["tipo"]])
            boxes_obj(f"forro_{a['id']}_{i}", [[r[0], y0 + H, r[1], r[2], y0 + H + 0.03, r[3]]], "teto", "acima")
    # Deck da sacada (os dois braços do L).
    poly = d["sacada"]["poly"]
    xs, zs = [p[0] for p in poly], [p[1] for p in poly]
    xm, ze, xe, zr = poly[0][0], poly[1][1], poly[2][0], poly[3][1]
    gx, gz = poly[4][0], poly[0][1]
    boxes_obj("deck_longo", [[min(xm, xe), y0, min(gz, ze), max(xm, xe), y0 + 0.02, max(gz, ze)]], "deck")
    boxes_obj("deck_curto", [[min(gx, xe), y0, min(zr, gz), max(gx, xe), y0 + 0.02, max(zr, gz)]], "deck")

    # Paredes (espessura 0,12 m; as pontas avançam quase meia espessura para fechar os cantos). A ponta fica 3 mm
    # DENTRO da parede vizinha: terminando exatamente na face dela, as duas faces coplanares saíam pretas no Cycles.
    # Ponta que dá para um vão de porta não avança (estreitaria o vão e ficaria coplanar com a verga).
    t = 0.06
    ext = t - 0.003
    vergas = [w for w in d["paredes"] if w["y0"] > 0]

    def junto_vao(w, x):
        return any(v["h"] == w["h"] and abs(v["c"] - w["c"]) < 1e-6 and (abs(v["lo"] - x) < 1e-6 or abs(v["hi"] - x) < 1e-6) for v in vergas)

    walls = []
    for w in d["paredes"]:
        cheia = w["y0"] == 0
        lo = w["lo"] - (ext if cheia and not junto_vao(w, w["lo"]) else 0)
        hi = w["hi"] + (ext if cheia and not junto_vao(w, w["hi"]) else 0)
        yy0, yy1 = y0 + w["y0"], y0 + w["y1"]
        walls.append([lo, yy0, w["c"] - t, hi, yy1, w["c"] + t] if w["h"] else [w["c"] - t, yy0, lo, w["c"] + t, yy1, hi])
    boxes_obj("paredes", walls, "pintura")
    # Revestimento dos banhos (porcelanato até o forro), sem cobrir os vãos de porta.
    portas = [p for p in d["portas"] if not p.get("correr") and p["w"] > 0]
    clad = []
    for a in d["ambientes"]:
        if a["tipo"] != "banho":
            continue
        for r in a["rects"]:
            for h, c, lo, hi, inward in ((True, r[1], r[0], r[2], 1), (True, r[3], r[0], r[2], -1), (False, r[0], r[1], r[3], 1), (False, r[2], r[1], r[3], -1)):
                parts = [(lo, hi)]
                for p in portas:
                    if (p["eixo"] == "x") == h and abs((p["p"][1] if h else p["p"][0]) - c) < 1e-6:
                        a0 = p["p"][0] if h else p["p"][1]
                        a1 = a0 + p["w"]
                        parts = [q for (u, v) in parts for q in ((u, min(v, a0)), (max(u, a1), v)) if q[1] - q[0] > 0.01]
                if any(L["h"] == h and abs(L["c"] - c) < 1e-6 for L in d["vidros"]["meus"]):
                    continue  # lado de fachada = janela, sem revestimento
                for u, v in parts:
                    off = c + inward * (t + 0.005)
                    clad.append([u + 0.06, y0, off, v - 0.06, y0 + H, off + inward * 0.01] if h else [off, y0, u + 0.06, off + inward * 0.01, y0 + H, v - 0.06])
    boxes_obj("revestimento_banhos", clad, "porcelanato")

    # Vidro da pele: da unidade (claro) e dos vizinhos (escuro).
    gl = []
    for L in d["vidros"]["meus"]:
        gl.append([L["lo"], y0, L["c"] - 0.01, L["hi"], y0 + H + 0.02, L["c"] + 0.01] if L["h"] else [L["c"] - 0.01, y0, L["lo"], L["c"] + 0.01, y0 + H + 0.02, L["hi"]])
    boxes_obj("vidro", gl, "vidro")
    gv = []
    for L in d["vidros"]["vizinhos"]:
        gv.append([L["lo"], y0, L["c"] - 0.01, L["hi"], y0 + H + 0.3, L["c"] + 0.01] if L["h"] else [L["c"] - 0.01, y0, L["lo"], L["c"] + 0.01, y0 + H + 0.3, L["hi"]])
    boxes_obj("vidro_vizinhos", gv, "vidro_vizinho")
    # Faixa acima do forro na linha da pele (esconde o vão entre o forro e a laje).
    boxes_obj("faixa_forro", [[L["lo"], y0 + H, L["c"] - 0.02, L["hi"], y0 + H + 0.33, L["c"] + 0.02] if L["h"] else [L["c"] - 0.02, y0 + H, L["lo"], L["c"] + 0.02, y0 + H + 0.33, L["hi"]] for L in d["vidros"]["meus"]], "caixilho", "acima")

    # Portas internas abertas a 90°; a de entrada, fechada.
    for i, p in enumerate(d["portas"]):
        if p.get("correr") or p["w"] <= 0:
            continue
        px, pz, w, lado = p["p"][0], p["p"][1], p["w"], p["lado"]
        if p.get("entrada"):
            if p["eixo"] == "x":
                box(f"porta_{i}", px, y0, pz - 0.02, px + w, y0 + d["portaH"], pz + 0.02, "freijo", "arquitetura")
            else:
                box(f"porta_{i}", px - 0.02, y0, pz, px + 0.02, y0 + d["portaH"], pz + w, "freijo", "arquitetura")
            continue
        if p["eixo"] == "x":
            hx = px + w if p.get("dob") else px
            box(f"porta_{i}", hx - 0.02 if not p.get("dob") else hx - 0.02, y0, min(pz, pz + lado * w), hx + 0.02, y0 + d["portaH"], max(pz, pz + lado * w), "laca_branca", "arquitetura")
        else:
            hz = pz + w if p.get("dob") else pz
            box(f"porta_{i}", min(px, px + lado * w), y0, hz - 0.02, max(px, px + lado * w), y0 + d["portaH"], hz + 0.02, "laca_branca", "arquitetura")

    # Cortinas: voil contínuo + painéis de linho franzidos nas pontas.
    for i, L in enumerate(d["cortinas"]):
        wave_strip(f"voil_{i}", L, y0 + 0.02, y0 + H - 0.04, L["lado"] * 0.16, 0.035, 0.16, "voil")
        for j, (a, bb) in enumerate(((L["lo"] + 0.02, L["lo"] + 0.5), (L["hi"] - 0.5, L["hi"] - 0.02))):
            wave_strip(f"cortina_{i}_{j}", {**L, "lo": a, "hi": bb}, y0 + 0.02, y0 + H - 0.04, L["lado"] * 0.24, 0.06, 0.11, "linho")
        cyl_line = [L["lo"], y0 + H - 0.03, L["c"] + L["lado"] * 0.2 - 0.008, L["hi"], y0 + H - 0.015, L["c"] + L["lado"] * 0.2 + 0.008] if L["h"] else [L["c"] + L["lado"] * 0.2 - 0.008, y0 + H - 0.03, L["lo"], L["c"] + L["lado"] * 0.2 + 0.008, y0 + H - 0.015, L["hi"]]
        boxes_obj(f"trilho_{i}", [cyl_line], "metal_preto", "mobiliario")

    # Móveis.
    log = []
    for p in d["pecas"]:
        if p["tipo"] == "asset":
            place_asset(p, y0, log)
        else:
            if p["proc"] == "box":
                p = dict(p)
                p["abertos"], p["parede"] = box_lados(d, p["r"])
            proc_piece(p, y0, d)
            log.append({"proc": p["proc"], "nota": p.get("nota", "")})
    if stats:
        log.append({"cidade": stats})
    return log


def box_lados(d, r):
    """Lados do box que não encostam em parede (recebem vidro) e a parede do chuveiro."""
    x0, z0, x1, z1 = r
    amb = next((a for a in d["ambientes"] for q in a["rects"] if q[0] - 1e-6 <= (x0 + x1) / 2 <= q[2] + 1e-6 and q[1] - 1e-6 <= (z0 + z1) / 2 <= q[3] + 1e-6), None)
    q = amb["rects"][0] if amb else r
    enc = {"s": abs(z0 - q[1]) < 0.1, "n": abs(z1 - q[3]) < 0.1, "o": abs(x0 - q[0]) < 0.1, "l": abs(x1 - q[2]) < 0.1}
    abertos = [k for k, v in enc.items() if not v]
    parede = next((k for k, v in enc.items() if v), "n")
    return abertos, parede


# ------------------------------------------------------------------ luz, câmera, render
def setup_device(scene):
    scene.render.engine = "CYCLES"
    prefs = bpy.context.preferences.addons["cycles"].preferences
    for kind in ("OPTIX", "CUDA", "HIP", "ONEAPI", "METAL"):
        try:
            prefs.compute_device_type = kind
        except TypeError:
            continue
        prefs.get_devices()
        gpus = [x for x in prefs.devices if x.type == kind]
        if gpus:
            for x in prefs.devices:
                x.use = x.type == kind
            scene.cycles.device = "GPU"
            return f"GPU {kind}: " + ", ".join(x.name for x in gpus)
    scene.cycles.device = "CPU"
    return "CPU"


def setup_light(scene, d, vista="cidade"):
    sd = d["sol"]
    sol_b = b(sd[0], sd[1], sd[2]).normalized()
    if NOITE[0]:
        az, el = (math.radians(v) for v in SOL_NOITE)
        sol_n = b(math.sin(az) * math.cos(el), math.sin(el), math.cos(az) * math.cos(el)).normalized()
        cidade.setup_sky(scene, tuple(sol_n), d["y0"] + d["alturaOlho"], CEU_NOITE_FORCA, 0.6)
        luzes_noite(scene, d)
        return
    if vista == "hdri":
        cidade.setup_hdri(scene, os.path.join(TEX, "rooftop_day", "rooftop_day.hdr"), HDRI_FORCA, 0.0)
    else:
        cidade.setup_sky(scene, tuple(sol_b), d["y0"] + d["alturaOlho"], CEU_FORCA, 0.6)

    s = bpy.data.lights.new("sol", type="SUN")
    s.energy = SOL_FORCA
    s.angle = math.radians(0.6)
    s.color = (1.0, 0.95, 0.88)
    o = bpy.data.objects.new("sol", s)
    o.rotation_euler = sol_b.to_track_quat("Z", "Y").to_euler()
    scene.collection.objects.link(o)

    # Preenchimento suave no forro de cada ambiente (luz rebatida de decorado), invisível para a câmera.
    for a in d["ambientes"]:
        for i, r in enumerate(a["rects"]):
            w, dd = r[2] - r[0], r[3] - r[1]
            if w * dd < 1.0:
                continue
            al = bpy.data.lights.new(f"forro_{a['id']}_{i}", type="AREA")
            al.shape = "RECTANGLE"
            al.size, al.size_y = w * 0.7, dd * 0.7
            al.energy = FILL_W_M2 * w * dd * (0.6 if a["tipo"] in ("banho", "servico") else 1.0)
            al.color = (1.0, 0.9, 0.78)
            ob = bpy.data.objects.new(f"forro_{a['id']}_{i}", al)
            ob.location = b((r[0] + r[2]) / 2, d["y0"] + d["peDireito"] - 0.02, (r[1] + r[3]) / 2)
            ob.visible_camera = False
            ob.visible_glossy = False
            scene.collection.objects.link(ob)

    # Portais de luz nas janelas da unidade (o Cycles amostra o céu por eles: menos ruído dentro).
    y0, H = d["y0"], d["peDireito"]
    for i, L in enumerate(d["vidros"]["meus"]):
        if L["hi"] - L["lo"] < 0.3:
            continue
        a = bpy.data.lights.new(f"portal_{i}", type="AREA")
        a.shape = "RECTANGLE"
        a.size = L["hi"] - L["lo"]
        a.size_y = H
        a.cycles.is_portal = True
        po = bpy.data.objects.new(f"portal_{i}", a)
        mid = (L["lo"] + L["hi"]) / 2
        inward = -1 if L["c"] > 0 else 1
        if L["h"]:
            po.location = b(mid, y0 + H / 2, L["c"] + inward * 0.03)
            normal = b(0, 0, inward)
        else:
            po.location = b(L["c"] + inward * 0.03, y0 + H / 2, mid)
            normal = b(inward, 0, 0)
        po.rotation_euler = (-normal).to_track_quat("Z", "Y").to_euler()
        scene.collection.objects.link(po)


def _luz(scene, nome, tipo, pos, energia, raio=0.05, area=None, spot=80.0):
    """Lâmpada quente; spot e área apontam para baixo (-Z do Blender, o padrão)."""
    L = bpy.data.lights.new(nome, type=tipo)
    L.energy = energia
    L.color = QUENTE
    if tipo in ("POINT", "SPOT"):
        L.shadow_soft_size = raio
    if tipo == "SPOT":
        L.spot_size = math.radians(spot)
        L.spot_blend = 0.65
    if tipo == "AREA":
        L.shape = "RECTANGLE"
        L.size, L.size_y = area
    o = bpy.data.objects.new(nome, L)
    o.location = pos
    scene.collection.objects.link(o)
    return o


def _pontos(lo, hi, passo, margem):
    """Posições ao longo de [lo, hi] com `margem` nas pontas e espaçamento ≈ `passo` (uma só no meio se não couber)."""
    span = hi - lo - 2 * margem
    if span < passo * 0.6:
        return [(lo + hi) / 2]
    n = round(span / passo) + 1
    return [lo + margem + span * i / (n - 1) for i in range(n)]


def luzes_noite(scene, d):
    """Iluminação de decorado à noite: spots embutidos no forro (disco de LED visível), pendente de papel aceso sobre a
    mesa, abajur de piso, pendentes de cabeceira, fita de LED sob o armário aéreo e sobre o espelho dos banhos, spots no
    forro da sacada; e um resto do preenchimento de dia (rebote), para os cantos não ficarem pretos.
    As peças visíveis (discos, fitas) só existem à noite: de dia o disco branco no forro branco não se nota."""
    y0, H = d["y0"], d["peDireito"]
    pecas = d["pecas"]
    centro = lambda r: ((r[0] + r[2]) / 2, (r[1] + r[3]) / 2)
    pend = [centro(p["r"]) for p in pecas if p.get("proc") == "pendente" or p.get("id") == "pendente_papel"]
    n = 0

    def spot(x, z, w, teto, nome):
        _luz(scene, nome, "SPOT", b(x, teto - 0.02, z), w, 0.03)
        cylinder(nome + "_disco", x, teto - 0.006, z, 0.035, 0.005, "led", "mobiliario", verts=24)

    for a in d["ambientes"]:
        for i, r in enumerate(a["rects"]):
            w, dd = r[2] - r[0], r[3] - r[1]
            if w * dd < 0.8:
                continue
            for x in _pontos(r[0], r[2], 1.7, 0.65):
                for z in _pontos(r[1], r[3], 1.7, 0.65):
                    if any(math.hypot(x - px, z - pz) < 0.8 for px, pz in pend):
                        continue
                    spot(x, z, SPOT_W.get(a["tipo"], 6.0), y0 + H, f"spot_{a['id']}_{n}")
                    n += 1
            al = _luz(scene, f"rebote_{a['id']}_{i}", "AREA", b((r[0] + r[2]) / 2, y0 + H - 0.02, (r[1] + r[3]) / 2), FILL_W_M2 * FILL_NOITE * w * dd, area=(w * 0.7, dd * 0.7))
            al.visible_camera = False
            al.visible_glossy = False

    for k, p in enumerate(pecas):
        r = p["r"]
        cx, cz = centro(r)
        if p.get("proc") == "pendente" or p.get("id") == "pendente_papel":
            _luz(scene, f"pendente_{k}", "POINT", b(cx, y0 + p.get("y", 0.0) - 0.03, cz), 22.0, 0.08)
        elif p.get("id") == "luminaria_piso":
            _luz(scene, f"abajur_{k}", "POINT", b(cx, y0 + 1.42, cz), 24.0, 0.1)
        elif p.get("id") == "modern_ceiling_lamp_01":
            _luz(scene, f"cabeceira_{k}", "POINT", b(cx, y0 + p.get("y", 0.0) + 0.05, cz), 8.0, 0.03)
        elif p.get("proc") == "aereo":
            ax0, az0, ax1, az1 = lado_rect(r, p.get("f") or "s", 0.35)
            fx0, fz0, fx1, fz1 = lado_rect((ax0, az0, ax1, az1), oposto(p.get("f") or "s"), 0.05)
            yb = y0 + p.get("y", 0.0)
            box(f"fita_aereo_{k}", fx0 + 0.02, yb - 0.008, fz0, fx1 - 0.02, yb - 0.001, fz1, "led", bevel=0)
            comp = max(fx1 - fx0, fz1 - fz0)
            _luz(scene, f"fita_aereo_{k}", "AREA", b((fx0 + fx1) / 2, yb - 0.012, (fz0 + fz1) / 2), 18.0 * comp, area=(max(fx1 - fx0, 0.03), max(fz1 - fz0, 0.03)))
        elif p.get("proc") == "bancada_banho":
            ex0, ez0, ex1, ez1 = lado_rect(r, p.get("f") or "s", 0.05)
            box(f"fita_espelho_{k}", ex0, y0 + 1.9, ez0, ex1, y0 + 1.915, ez1, "led", bevel=0)
            _luz(scene, f"fita_espelho_{k}", "AREA", b((ex0 + ex1) / 2, y0 + 1.89, (ez0 + ez1) / 2), 14.0, area=(max(ex1 - ex0, 0.04), max(ez1 - ez0, 0.04)))

    # Sacada: spots no forro (face de baixo da laje de cima), no meio de cada braço do L.
    poly = d["sacada"]["poly"]
    xm, ze, xe, zr = poly[0][0], poly[1][1], poly[2][0], poly[3][1]
    gx, gz = poly[4][0], poly[0][1]
    teto = d.get("tetoSacada", y0 + 2.73)
    # 20 W (com 10 W o deck escuro sumia no preto).
    for x in _pontos(min(xm, xe), max(xm, xe), 1.9, 0.7):
        spot(x, (gz + ze) / 2, 20.0, teto, f"spot_sacada_{n}")
        n += 1
    for z in _pontos(min(zr, gz), max(zr, gz), 1.9, 0.7):
        spot((gx + xe) / 2, z, 20.0, teto, f"spot_sacada_{n}")
        n += 1
    print(f"[apto] noite: {n} spots + pendentes, abajur, fitas de LED")


def setup_render(scene, samples, res_w):
    cy = scene.cycles
    cy.samples = samples
    cy.use_adaptive_sampling = True
    cy.adaptive_threshold = 0.04
    cy.use_denoising = True
    try:
        cy.denoiser = "OPENIMAGEDENOISE"
    except Exception:
        pass
    cy.max_bounces = 8
    cy.diffuse_bounces = 4
    cy.glossy_bounces = 3
    cy.transmission_bounces = 8
    cy.transparent_max_bounces = 8
    cy.sample_clamp_indirect = 12.0
    cy.caustics_reflective = False
    cy.caustics_refractive = False
    cy.blur_glossy = 1.0
    scene.render.use_persistent_data = True
    scene.render.resolution_x = res_w
    scene.render.resolution_y = res_w // 2
    scene.render.resolution_percentage = 100
    scene.render.image_settings.file_format = "PNG"
    scene.render.image_settings.color_depth = "8"
    vs = scene.view_settings
    try:
        vs.view_transform = "AgX"
        vs.look = "AgX - Medium High Contrast"
    except Exception:
        pass
    vs.exposure = EXPOSICAO_NOITE if NOITE[0] else EXPOSICAO


def pano_camera(scene):
    cd = bpy.data.cameras.new("pano")
    cd.type = "PANO"
    try:
        cd.panorama_type = "EQUIRECTANGULAR"
    except Exception:
        cd.cycles.panorama_type = "EQUIRECTANGULAR"
    cd.clip_start = 0.05
    cd.clip_end = 4000
    cam = bpy.data.objects.new("pano", cd)
    scene.collection.objects.link(cam)
    scene.camera = cam
    return cam


def render_to(scene, path):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    tmp = path[:-4] + ".tmp.png"
    scene.render.filepath = tmp
    bpy.ops.render.render(write_still=True)
    os.replace(tmp, path)


def main():
    args = parse_args()
    with open(args["in"], encoding="utf-8") as fh:
        d = json.load(fh)
    out = args["out"]
    modo = args.get("modo", "preview")
    hora = args.get("hora", "dia")
    NOITE[0] = cidade.NOITE[0] = hora == "noite"
    # Final: 8192 px a 16 amostras + OIDN. Nesta máquina (CPU de notebook, sem GPU no Cycles) dá ≈ 40–60 min por nó;
    # o tour quase sempre mostra o nível 4096, onde isso equivale a 64 amostras por pixel. À noite 24 (luzes pequenas
    # fazem mais ruído).
    samples = int(args.get("samples", "48" if modo == "preview" else ("24" if NOITE[0] else "16")))
    res = int(args.get("res", "1536" if modo == "preview" else "8192"))
    force = args.get("force") == "true"
    vista = args.get("vista", "cidade")
    tag = args.get("tag", "")
    nos = [n for n in d["nos"] if "nos" not in args or n["id"] in args["nos"].split(",")]

    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene = bpy.context.scene
    device = setup_device(scene)
    t0 = time.time()
    setup_light(scene, d, vista)  # antes da cidade: a neblina dos materiais usa os parâmetros do céu
    log = build(d, vista)
    setup_render(scene, samples, res)
    print(f"[apto] Blender {bpy.app.version_string}, {device}; montado em {time.time() - t0:.1f} s; {len(log)} peças; provisórias: {d['provisorias']}")
    os.makedirs(out, exist_ok=True)
    with open(os.path.join(out, f"pecas_{modo}.json"), "w", encoding="utf-8") as fh:
        json.dump(log, fh, ensure_ascii=False, indent=1)
    if "blend" in args:
        bpy.ops.wm.save_as_mainfile(filepath=os.path.abspath(args["blend"]))

    # Tempos acumulam entre etapas (antes cada etapa sobrescrevia o arquivo).
    tpath = os.path.join(out, f"tempos_{modo}.json")
    try:
        with open(tpath, encoding="utf-8") as fh:
            tempos_ant = json.load(fh).get("segundos", {})
    except Exception:
        tempos_ant = {}
    tempos = {}
    sufixo = f"{hora}_{d['faixa']}" + (f"_{tag}" if tag else "") + ("_preview" if modo == "preview" else "")
    cam = pano_camera(scene)
    for n in nos:
        path = os.path.join(out, n["id"], f"{sufixo}.png")
        if os.path.exists(path) and not force:
            print(f"[apto] {n['id']}: já existe, pulando")
            continue
        x, z = n["pos"]
        cam.location = b(x, d["y0"] + d["alturaOlho"], z)
        cam.rotation_euler = (math.pi / 2, 0, 0)  # centro da imagem = norte (+Y no Blender)
        t1 = time.time()
        render_to(scene, path)
        seg = round(time.time() - t1)
        tempos[f"{n['id']}/{sufixo}"] = seg
        print(f"[apto] {n['id']}: {seg} s → {path}")
        with open(tpath, "w", encoding="utf-8") as fh:
            json.dump({"blender": bpy.app.version_string, "device": device, "samples": samples, "res": res, "segundos": {**tempos_ant, **tempos}}, fh)

    if args.get("planta") == "true":
        path = os.path.join(out, f"planta_{sufixo}.png")
        if force or not os.path.exists(path):
            # Vista de conferência: forro e laje de cima somem da câmera E da luz (o sol entra de cima).
            for o in col("acima").objects:
                o.visible_camera = False
                o.visible_shadow = False
                o.visible_diffuse = False
                o.visible_glossy = False
            for o in scene.objects:
                if o.type == "LIGHT" and o.name.startswith("forro_"):
                    o.hide_render = True
            xs = [r[i] for a in d["ambientes"] for r in a["rects"] for i in (0, 2)] + [p[0] for p in d["sacada"]["poly"]]
            zs = [r[i] for a in d["ambientes"] for r in a["rects"] for i in (1, 3)] + [p[1] for p in d["sacada"]["poly"]]
            cd = bpy.data.cameras.new("topo")
            cd.type = "ORTHO"
            cd.ortho_scale = max(max(xs) - min(xs), max(zs) - min(zs)) + 1.0
            top = bpy.data.objects.new("topo", cd)
            scene.collection.objects.link(top)
            top.location = b((min(xs) + max(xs)) / 2, d["y0"] + d["peDireito"] - 0.05, (min(zs) + max(zs)) / 2)
            top.rotation_euler = (0, 0, 0)
            scene.camera = top
            ex, ez = max(xs) - min(xs) + 1, max(zs) - min(zs) + 1
            scene.render.resolution_x = 1800
            scene.render.resolution_y = int(1800 * ez / ex)
            render_to(scene, path)
            print(f"[apto] planta → {path}")


# Com -P o Blender roda o script como __main__; build_comuns.py importa este módulo só pelas funções.
if __name__ == "__main__":
    main()

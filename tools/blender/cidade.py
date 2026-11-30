"""
Vista pela janela (PLAN §7.2 item 4, decisão D3): céu físico + cidade procedural em volta da torre, para os panoramas.
Importado por build_apartment.py (e pelo render das áreas comuns na M-11). Determinístico: mesma semente, mesma cidade.

Por que geometria e não HDRI: a vista precisa MUDAR entre as faixas baixa/média/alta (PLAN §5). Um HDRI é uma foto de
um ponto só; a cidade 3D muda sozinha com a altura da câmera (na baixa, as quadras vizinhas e as copas na altura do
olho; na alta, os telhados e o horizonte). Ver Diário de decisões (M-9).

Camadas, de perto para longe:
  1. as quadras do hero (entornoBoxes(), mesmas posições do site) com fachada procedural no lugar do bloco branco;
  2. quadras novas no mesmo grid de 44 m até ~2,2 km, com 1 a 4 prédios por quadra, alturas por zona e dois polos
     de torres (skyline);
  3. ruas, calçadas e lotes no shader do chão; árvores instanciadas nas calçadas, na praça diante da torre e no lote;
  4. morros baixos a 3,5–9 km, só silhueta;
  5. perspectiva aérea: tudo se mistura com a cor do céu no horizonte conforme a distância (o mesmo céu, então o lado
     do sol clareia mais, como na foto real).
Eixos do Blender: X leste, Y norte, Z cima (o build_apartment converte os dados da torre com b()).
"""
import bmesh
import bpy
import math
from mathutils import Vector

GRID = 44.0  # módulo das quadras do entorno do hero (src/tower/geometry.ts)
OFF_Y = -20.0  # deslocamento norte-sul do grid (z = gz*44 - 20 na torre)
RAIO_CELULAS = 50  # quadras geradas até ~2,2 km
NEBLINA_M = 2600.0  # distância em que a perspectiva aérea chega a 63 %

SKY = {}  # parâmetros do céu (preenchidos em setup_sky) para a neblina usar o mesmo céu
# Noite (M-10): janelas acesas, ruas iluminadas, postes e neblina mais longa. Ligado pelo build_apartment com --hora=noite;
# de dia nada muda (o lote de dia da M-9 continua idêntico).
NOITE = [False]
NEBLINA_NOITE_M = 5200.0
# Árvores com folhas de verdade (galhos + milhares de folhas por copa) nas árvores do lote e do hero até R_DETALHE do
# centro da torre. Ligado pelo build_comuns no térreo, onde o jardim fica a poucos metros do vidro e a copa-bolha da
# cidade aparecia facetada. Nos apartamentos fica desligado (de cima, a copa simples basta e o lote da M-9 não muda).
ARVORE_DETALHE = [False]
R_DETALHE = 160.0


def _lin(hexstr):
    from mathutils import Color

    h = hexstr.lstrip("#")
    c = Color()
    c.r, c.g, c.b = (int(h[k : k + 2], 16) / 255 for k in (0, 2, 4))
    c = c.from_srgb_to_scene_linear()
    return (c.r, c.g, c.b, 1.0)


class _G:
    """Atalhos para montar grafos de nós sem 200 linhas de links."""

    def __init__(self, nt):
        self.nt = nt

    def new(self, t, **kw):
        n = self.nt.nodes.new(t)
        for k, v in kw.items():
            setattr(n, k, v)
        return n

    def put(self, sock, v):
        if isinstance(v, (int, float)):
            sock.default_value = v
        elif isinstance(v, tuple):
            sock.default_value = v
        else:
            self.nt.links.new(v, sock)

    def m(self, op, a, b=None, c=None, clamp=False):
        n = self.new("ShaderNodeMath", operation=op, use_clamp=clamp)
        self.put(n.inputs[0], a)
        if b is not None:
            self.put(n.inputs[1], b)
        if c is not None:
            self.put(n.inputs[2], c)
        return n.outputs[0]

    def mix(self, fac, a, b):
        n = self.new("ShaderNodeMix", data_type="RGBA")
        self.put(n.inputs["Factor"], fac)
        self.put(n.inputs["A"], a)
        self.put(n.inputs["B"], b)
        return n.outputs["Result"]

    def sep(self, vec):
        n = self.new("ShaderNodeSeparateXYZ")
        self.put(n.inputs[0], vec)
        return n.outputs

    def comb(self, x, y, z):
        n = self.new("ShaderNodeCombineXYZ")
        self.put(n.inputs[0], x)
        self.put(n.inputs[1], y)
        self.put(n.inputs[2], z)
        return n.outputs[0]

    def white(self, w):
        n = self.new("ShaderNodeTexWhiteNoise", noise_dimensions="1D")
        self.put(n.inputs["W"], w)
        return n.outputs["Value"]

    def noise(self, vec, scale, detail=2.0):
        n = self.new("ShaderNodeTexNoise")
        self.put(n.inputs["Vector"], vec)
        n.inputs["Scale"].default_value = scale
        n.inputs["Detail"].default_value = detail
        return n.outputs["Fac"]


def _sky_node(g):
    s = g.new("ShaderNodeTexSky", sky_type="MULTIPLE_SCATTERING", sun_disc=False)
    s.sun_elevation = SKY["el"]
    s.sun_rotation = SKY["rot"]
    s.altitude = SKY["alt"]
    s.aerosol_density = SKY["aerosol"]
    return s


def _neblina(g, shader_out):
    """Perspectiva aérea: mistura o shader com a cor do céu NO HORIZONTE na direção do olhar, pela distância."""
    cam = g.new("ShaderNodeCameraData")
    dist = cam.outputs["View Distance"]
    fac = g.m("SUBTRACT", 1.0, g.m("EXPONENT", g.m("DIVIDE", g.m("MULTIPLY", dist, -1.0), NEBLINA_NOITE_M if NOITE[0] else NEBLINA_M)), clamp=True)
    fac = g.m("MULTIPLY", fac, 0.94)
    geo = g.new("ShaderNodeNewGeometry")
    d = g.sep(geo.outputs["Incoming"])  # aponta para o observador: a direção do olhar é o oposto
    dx, dy = g.m("MULTIPLY", d[0], -1.0), g.m("MULTIPLY", d[1], -1.0)
    vec = g.new("ShaderNodeVectorMath", operation="NORMALIZE")
    g.put(vec.inputs[0], g.comb(dx, dy, 0.035))
    sky = _sky_node(g)
    g.put(sky.inputs["Vector"], vec.outputs["Vector"])
    em = g.new("ShaderNodeEmission")
    g.put(em.inputs["Color"], sky.outputs["Color"])
    em.inputs["Strength"].default_value = SKY["strength"]
    mx = g.new("ShaderNodeMixShader")
    g.put(mx.inputs["Fac"], fac)
    g.put(mx.inputs[1], shader_out)
    g.put(mx.inputs[2], em.outputs["Emission"])
    return mx.outputs["Shader"]


def _material(name, build):
    m = bpy.data.materials.new(name)
    try:
        m.use_nodes = True
    except Exception:
        pass
    nt = m.node_tree
    nt.nodes.clear()
    g = _G(nt)
    out = g.new("ShaderNodeOutputMaterial")
    g.put(out.inputs["Surface"], _neblina(g, build(g)))
    if NOITE[0]:
        try:
            m.emission_sampling = "NONE"  # janelas e postes só aparecem (não são amostrados como luz: menos ruído dentro)
        except Exception:
            pass
    return m


# ------------------------------------------------------------------ materiais
PALETA = ["#d8d0c2", "#c6bfb3", "#b4ada3", "#a07e66", "#cdbd9c", "#8e8a84", "#ded8cd", "#b9a58c"]


def mat_fachada():
    """Fachada procedural: caixilhos por pavimento, módulo e cor por prédio (atributo de face 'rnd'), vidro reflexivo,
    faixa de laje, cobertura. Paredes alinhadas aos eixos: a coordenada horizontal é x·|ny| + y·|nx|."""

    def build(g):
        tc = g.new("ShaderNodeTexCoord")
        p = g.sep(tc.outputs["Object"])
        geo = g.new("ShaderNodeNewGeometry")
        n = g.sep(geo.outputs["Normal"])
        ax, ay, az = (g.m("ABSOLUTE", n[i]) for i in range(3))
        u = g.m("ADD", g.m("MULTIPLY", p[0], ay), g.m("MULTIPLY", p[1], ax))
        r = g.new("ShaderNodeAttribute", attribute_type="GEOMETRY", attribute_name="rnd").outputs["Fac"]
        rk = lambda k: g.white(g.m("MULTIPLY_ADD", r, 137.0, float(k)))
        mw = g.m("MULTIPLY_ADD", rk(1), 1.9, 1.3)
        fh = g.m("MULTIPLY_ADD", rk(2), 0.4, 2.9)
        cu, cv = g.m("DIVIDE", u, mw), g.m("DIVIDE", p[2], fh)
        fu, fv = g.m("FRACT", cu), g.m("FRACT", cv)
        fita = g.m("GREATER_THAN", rk(4), 0.72)  # prédio de janela em fita (vidro contínuo no pavimento)
        a = g.m("MULTIPLY", g.m("MULTIPLY_ADD", rk(3), 0.28, 0.08), g.m("SUBTRACT", 1.0, fita))
        wu = g.m("MULTIPLY", g.m("GREATER_THAN", fu, g.m("SUBTRACT", a, 0.001)), g.m("LESS_THAN", fu, g.m("SUBTRACT", 1.0, a)))
        wv = g.m("MULTIPLY", g.m("GREATER_THAN", fv, 0.30), g.m("LESS_THAN", fv, 0.86))
        parede = g.m("LESS_THAN", az, 0.5)
        terreo = g.m("GREATER_THAN", p[2], 3.2)  # sem janela colada no chão
        mask = g.m("MULTIPLY", g.m("MULTIPLY", wu, wv), g.m("MULTIPLY", parede, terreo))
        # cor de cada janela: vidro escuro, algumas com cortina clara
        cell = g.comb(g.m("FLOOR", cu), g.m("FLOOR", cv), g.m("MULTIPLY", r, 91.0))
        wn = g.new("ShaderNodeTexWhiteNoise", noise_dimensions="3D")
        g.put(wn.inputs["Vector"], cell)
        jan = g.mix(wn.outputs["Value"], _lin("#1c2328"), _lin("#3a454c"))
        jan = g.mix(g.m("GREATER_THAN", wn.outputs["Value"], 0.78), jan, _lin("#8a857a"))
        ramp = g.new("ShaderNodeValToRGB")
        cr = ramp.color_ramp
        cr.interpolation = "CONSTANT"
        while len(cr.elements) < len(PALETA):
            cr.elements.new(0.5)
        for i, hx in enumerate(PALETA):
            cr.elements[i].position = i / len(PALETA)
            cr.elements[i].color = _lin(hx)
        g.put(ramp.inputs["Fac"], rk(5))
        sujo = g.m("MULTIPLY_ADD", g.noise(tc.outputs["Object"], 0.35, 3.0), 0.16, 0.86)
        mul = g.new("ShaderNodeMix", data_type="RGBA", blend_type="MULTIPLY")
        mul.inputs["Factor"].default_value = 1.0
        g.put(mul.inputs["A"], ramp.outputs["Color"])
        g.put(mul.inputs["B"], g.comb(sujo, sujo, sujo))
        parede_cor = mul.outputs["Result"]
        laje = g.m("MULTIPLY", g.m("LESS_THAN", fv, 0.07), parede)
        parede_cor = g.mix(g.m("MULTIPLY", laje, 0.35), parede_cor, _lin("#5e5a55"))
        cor = g.mix(mask, parede_cor, jan)
        cor = g.mix(g.m("GREATER_THAN", az, 0.5), cor, _lin("#7b766f"))
        bsdf = g.new("ShaderNodeBsdfPrincipled")
        g.put(bsdf.inputs["Base Color"], cor)
        g.put(bsdf.inputs["Roughness"], g.m("MULTIPLY_ADD", mask, -0.78, 0.88))
        if NOITE[0]:
            # Janelas acesas: ~28 % das janelas, quase todas quentes (algumas brancas frias), intensidade por janela.
            # (40 % e força até 6,5 lavavam a cidade num bloco branco no primeiro teste.)
            wn2 = g.new("ShaderNodeTexWhiteNoise", noise_dimensions="3D")
            g.put(wn2.inputs["Vector"], g.comb(g.m("FLOOR", cu), g.m("FLOOR", cv), g.m("MULTIPLY_ADD", r, 53.0, 7.0)))
            v2 = wn2.outputs["Value"]
            aceso = g.m("MULTIPLY", g.m("GREATER_THAN", v2, 0.72), mask)
            tom = g.mix(g.m("GREATER_THAN", wn.outputs["Value"], 0.85), _lin("#ffb35e"), _lin("#dfe6ee"))
            g.put(bsdf.inputs["Emission Color"], tom)
            g.put(bsdf.inputs["Emission Strength"], g.m("MULTIPLY", aceso, g.m("MULTIPLY_ADD", wn.outputs["Value"], 1.8, 0.4)))
        return bsdf.outputs["BSDF"]

    return _material("fachada_cidade", build)


def mat_chao():
    """Ruas (asfalto 11 m), calçadas e lotes no grid de 44 m; longe da cidade, campo."""

    def build(g):
        tc = g.new("ShaderNodeTexCoord")
        p = g.sep(tc.outputs["Object"])

        def dist_rua(c, off):
            q = g.m("FRACT", g.m("ADD", g.m("DIVIDE", g.m("SUBTRACT", c, off), GRID), 0.5))
            return g.m("MULTIPLY", g.m("ABSOLUTE", g.m("SUBTRACT", q, 0.5)), GRID)

        d = g.m("MINIMUM", dist_rua(p[0], GRID / 2), dist_rua(p[1], OFF_Y + GRID / 2))
        vl = g.new("ShaderNodeVectorMath", operation="LENGTH")
        g.put(vl.inputs[0], g.comb(p[0], p[1], 0.0))
        raio = vl.outputs["Value"]
        cidade = g.m("LESS_THAN", raio, RAIO_CELULAS * GRID + 60)
        asfalto = g.m("MULTIPLY", g.m("LESS_THAN", d, 5.5), cidade)
        calcada = g.m("MULTIPLY", g.m("LESS_THAN", d, 8.5), cidade)
        lote = g.mix(g.m("GREATER_THAN", g.noise(tc.outputs["Object"], 0.04, 3.0), 0.55), _lin("#8a857a"), _lin("#5f6a3e"))
        campo = g.mix(g.noise(tc.outputs["Object"], 0.002, 4.0), _lin("#6b7046"), _lin("#7d7a5e"))
        cor = g.mix(cidade, campo, lote)
        cor = g.mix(calcada, cor, _lin("#a49e93"))
        cor = g.mix(asfalto, cor, _lin("#3f3f3e"))
        bsdf = g.new("ShaderNodeBsdfPrincipled")
        g.put(bsdf.inputs["Base Color"], cor)
        bsdf.inputs["Roughness"].default_value = 0.9
        if NOITE[0]:
            # Ruas iluminadas: a malha de calçadas e pistas vira o desenho quente da cidade à noite vista do alto.
            # Fraco: a 0,22 as calçadas da praça saíam cor de areia, como se fosse dia.
            luz = g.m("ADD", g.m("MULTIPLY", calcada, 0.5), g.m("MULTIPLY", asfalto, 0.1))
            g.put(bsdf.inputs["Emission Color"], _lin("#ff9d45"))
            g.put(bsdf.inputs["Emission Strength"], g.m("MULTIPLY", luz, 0.07))
        return bsdf.outputs["BSDF"]

    return _material("chao_cidade", build)


def _postes(collection, rnd):
    """Noite: luminárias de poste (pontos quentes a 7 m) nas calçadas até 1,8 km, uma malha só."""
    def build(g):
        em = g.new("ShaderNodeEmission")
        em.inputs["Color"].default_value = _lin("#ffd29a")
        em.inputs["Strength"].default_value = 40.0
        return em.outputs["Emission"]

    pm = _material("poste", build)
    bx = _Boxes()
    R = 1800.0
    n = 0
    for k in range(-int(R // GRID) - 1, int(R // GRID) + 2):
        lx = k * GRID + GRID / 2
        ly = k * GRID + OFF_Y + GRID / 2
        t = -R + rnd() * 30
        while t < R:
            for x, y in ((lx + 6.2, t), (t, ly + 6.2)):
                if math.hypot(x, y) < R and not (abs(x) < 60 and abs(y) < 60):
                    bx.add(x - 0.35, y - 0.35, 6.8, x + 0.35, y + 0.35, 7.1, 0.0)
                    n += 1
            t += 32.0
    bx.obj("postes", pm, collection)
    return n


def mat_simples(name, hex_a, hex_b, scale, rough=0.85, translucido=0.0):
    def build(g):
        tc = g.new("ShaderNodeTexCoord")
        cor = g.mix(g.noise(tc.outputs["Object"], scale, 4.0), _lin(hex_a), _lin(hex_b))
        bsdf = g.new("ShaderNodeBsdfPrincipled")
        g.put(bsdf.inputs["Base Color"], cor)
        bsdf.inputs["Roughness"].default_value = rough
        if not translucido:
            return bsdf.outputs["BSDF"]
        tr = g.new("ShaderNodeBsdfTranslucent")
        g.put(tr.inputs["Color"], cor)
        mx = g.new("ShaderNodeMixShader")
        mx.inputs["Fac"].default_value = translucido
        g.put(mx.inputs[1], bsdf.outputs["BSDF"])
        g.put(mx.inputs[2], tr.outputs["BSDF"])
        return mx.outputs["Shader"]

    return _material(name, build)


# ------------------------------------------------------------------ geometria
class _Boxes:
    """Acumula caixas (min/max no Blender) com um valor 'rnd' por caixa → um objeto, atributo de face."""

    def __init__(self):
        self.bm = bmesh.new()
        self.layer = self.bm.faces.layers.float.new("rnd")

    def add(self, x0, y0, z0, x1, y1, z1, rnd, topo=True):
        vs = [self.bm.verts.new((x, y, z)) for x in (x0, x1) for y in (y0, y1) for z in (z0, z1)]
        faces = [(0, 4, 5, 1), (2, 3, 7, 6), (0, 1, 3, 2), (4, 6, 7, 5), (1, 5, 7, 3)]  # sem a base (nunca vista)
        if not topo:
            faces = faces[:4]
        for f in faces:
            face = self.bm.faces.new([vs[i] for i in f])
            face[self.layer] = rnd

    def obj(self, name, material, collection):
        bmesh.ops.recalc_face_normals(self.bm, faces=self.bm.faces)
        me = bpy.data.meshes.new(name)
        self.bm.to_mesh(me)
        self.bm.free()
        me.materials.append(material)
        o = bpy.data.objects.new(name, me)
        collection.objects.link(o)
        return o


def _rng(seed):
    s = [seed]

    def rnd():
        s[0] = (s[0] * 16807) % 2147483647
        return s[0] / 2147483647

    return rnd


def _arvores_prototipos(collection_parent):
    """3 árvores (tronco + copa irregular) numa coleção fora da cena, instanciadas depois."""
    copa = mat_simples("copa", "#3f4f2a", "#6d7b3c", 1.4, 0.8, 0.25)
    tronco = mat_simples("tronco", "#4a3b2e", "#5c4a39", 4.0, 0.9)
    tex = bpy.data.textures.new("copa_ruido", type="CLOUDS")
    tex.noise_scale = 0.9
    protos = []
    for k, (h, rc) in enumerate(((5.5, 2.4), (7.5, 3.0), (4.2, 1.9))):
        c = bpy.data.collections.new(f"arvore_{k}")
        bm = bmesh.new()
        bmesh.ops.create_cone(bm, cap_ends=True, segments=8, radius1=0.16, radius2=0.11, depth=h * 0.55)
        bmesh.ops.translate(bm, verts=bm.verts, vec=(0, 0, h * 0.275))
        me = bpy.data.meshes.new(f"tronco_{k}")
        bm.to_mesh(me)
        bm.free()
        me.materials.append(tronco)
        t = bpy.data.objects.new(f"tronco_{k}", me)
        c.objects.link(t)
        rnd = _rng(101 + k)
        for j in range(4):
            bm = bmesh.new()
            bmesh.ops.create_icosphere(bm, subdivisions=3, radius=rc * (0.75 if j else 1.0))
            ox, oy, oz = ((rnd() - 0.5) * rc, (rnd() - 0.5) * rc, h * 0.72 + (rnd() - 0.3) * rc * 0.6) if j else (0, 0, h * 0.72)
            bmesh.ops.translate(bm, verts=bm.verts, vec=(ox, oy, oz))
            me = bpy.data.meshes.new(f"copa_{k}_{j}")
            bm.to_mesh(me)
            bm.free()
            for pl in me.polygons:
                pl.use_smooth = True
            me.materials.append(copa)
            o = bpy.data.objects.new(f"copa_{k}_{j}", me)
            o.scale = (1, 1, 0.85)
            dm = o.modifiers.new("ruido", "DISPLACE")
            dm.texture = tex
            dm.texture_coords = "GLOBAL"
            dm.strength = rc * 0.45
            dm.mid_level = 0.5
            c.objects.link(o)
        protos.append(c)
    return protos


def mat_folha():
    """Folha: cor por folha (Random Per Island) e por árvore (Object Info), meio translúcida (sol atravessando a copa)."""

    def build(g):
        geo = g.new("ShaderNodeNewGeometry")
        ob = g.new("ShaderNodeObjectInfo")
        r = g.m("ADD", g.m("MULTIPLY", geo.outputs["Random Per Island"], 0.7), g.m("MULTIPLY", ob.outputs["Random"], 0.3))
        rampa = g.new("ShaderNodeValToRGB")
        els = rampa.color_ramp.elements
        els[0].position, els[0].color = 0.0, _lin("#2c3f1d")
        els[1].position, els[1].color = 1.0, _lin("#7c8a3c")
        meio = els.new(0.5)
        meio.color = _lin("#4b6026")
        g.put(rampa.inputs["Fac"], r)
        cor = rampa.outputs["Color"]
        bsdf = g.new("ShaderNodeBsdfPrincipled")
        g.put(bsdf.inputs["Base Color"], cor)
        bsdf.inputs["Roughness"].default_value = 0.62  # menos brilho especular: a copa cintilava em pontos brancos
        tr = g.new("ShaderNodeBsdfTranslucent")
        g.put(tr.inputs["Color"], g.mix(0.45, cor, _lin("#b9c45c")))
        mx = g.new("ShaderNodeMixShader")
        mx.inputs["Fac"].default_value = 0.28
        g.put(mx.inputs[1], bsdf.outputs["BSDF"])
        g.put(mx.inputs[2], tr.outputs["BSDF"])
        return mx.outputs["Shader"]

    return _material("folha", build)


def _galho(bm, p0, p1, r0, r1, seg=8):
    """Cone de p0 a p1 (raio r0 → r1) dentro do bmesh."""
    from mathutils import Matrix

    d = p1 - p0
    res = bmesh.ops.create_cone(bm, cap_ends=False, segments=seg, radius1=r0, radius2=r1, depth=d.length)
    rot = d.to_track_quat("Z", "Y").to_matrix().to_4x4()
    bmesh.ops.transform(bm, matrix=Matrix.Translation((p0 + p1) / 2) @ rot, verts=res["verts"])


def _arvores_detalhadas():
    """As mesmas 3 árvores (altura, raio da copa) de _arvores_prototipos, agora com tronco, galhos que aparecem nos
    vãos da copa, um miolo escuro (a copa não fica vazada) e ~10–16 mil folhas em tufos perto da superfície.
    Folha = losango de ~19 × 9 cm: a 8 m do vidro, num panorama de 8192, ocupa ~20 px (lê como folha, não como bolha)."""
    folha = mat_folha()
    tronco = bpy.data.materials.get("tronco") or mat_simples("tronco", "#4a3b2e", "#5c4a39", 4.0, 0.9)
    miolo = mat_simples("copa_miolo", "#223017", "#34441f", 1.2, 0.9)
    tex = bpy.data.textures.get("copa_ruido")
    protos = []
    for k, (h, rc) in enumerate(((5.5, 2.4), (7.5, 3.0), (4.2, 1.9))):
        c = bpy.data.collections.new(f"arvore_det_{k}")
        rnd = _rng(331 + k)
        zc = h * 0.72
        centro = Vector((0, 0, zc))

        # Tronco levemente inclinado + galhos principais e secundários.
        bm = bmesh.new()
        topo = Vector(((rnd() - 0.5) * 0.3, (rnd() - 0.5) * 0.3, h * 0.55))
        _galho(bm, Vector((0, 0, -0.05)), topo, 0.17 * rc / 2.4, 0.1 * rc / 2.4, 10)
        for j in range(6):
            a = j / 6 * 2 * math.pi + rnd() * 0.6
            base = topo * (0.8 + rnd() * 0.2)
            ponta = centro + Vector((math.cos(a) * rc * 0.62, math.sin(a) * rc * 0.62, (rnd() - 0.3) * rc * 0.45))
            _galho(bm, base, ponta, 0.075, 0.025)
            meio_g = base.lerp(ponta, 0.55)
            for _ in range(2):
                fim = meio_g + Vector(((rnd() - 0.5) * rc * 0.7, (rnd() - 0.5) * rc * 0.7, rnd() * rc * 0.45))
                _galho(bm, meio_g, fim, 0.035, 0.012, 6)
        me = bpy.data.meshes.new(f"tronco_det_{k}")
        bm.to_mesh(me)
        bm.free()
        for pl in me.polygons:
            pl.use_smooth = True
        me.materials.append(tronco)
        c.objects.link(bpy.data.objects.new(f"tronco_det_{k}", me))

        # Miolo escuro, deformado como a copa antiga.
        bm = bmesh.new()
        bmesh.ops.create_icosphere(bm, subdivisions=3, radius=rc * 0.62)
        bmesh.ops.translate(bm, verts=bm.verts, vec=centro)
        me = bpy.data.meshes.new(f"miolo_{k}")
        bm.to_mesh(me)
        bm.free()
        for pl in me.polygons:
            pl.use_smooth = True
        me.materials.append(miolo)
        o = bpy.data.objects.new(f"miolo_{k}", me)
        o.scale = (1, 1, 0.82)
        if tex:
            dm = o.modifiers.new("ruido", "DISPLACE")
            dm.texture = tex
            dm.texture_coords = "GLOBAL"
            dm.strength = rc * 0.3
            dm.mid_level = 0.5
        c.objects.link(o)

        # Folhas em tufos, mais densas na casca do tufo.
        verts, faces = [], []
        for _ in range(int(14 * rc)):
            dz = rnd() * 2 - 1
            a = rnd() * 2 * math.pi
            s = math.sqrt(1 - dz * dz)
            u = 0.5 + 0.45 * rnd()
            tufo = centro + Vector((math.cos(a) * s * rc * u, math.sin(a) * s * rc * u, dz * rc * u * 0.8))
            cr = rc * (0.26 + 0.12 * rnd())
            for _ in range(520):
                fz = rnd() * 2 - 1
                fa = rnd() * 2 * math.pi
                fs = math.sqrt(1 - fz * fz)
                dirv = Vector((math.cos(fa) * fs, math.sin(fa) * fs, fz))
                q = tufo + dirv * cr * (1 - 0.5 * rnd() ** 2)
                n = (dirv + Vector((rnd() - 0.5, rnd() - 0.5, rnd() - 0.3)) * 1.2).normalized()
                t = n.orthogonal().normalized()
                ang = rnd() * 2 * math.pi
                t = t * math.cos(ang) + n.cross(t) * math.sin(ang)
                sv = n.cross(t)
                L = 0.16 + 0.07 * rnd()
                W = L * 0.48
                i = len(verts)
                verts += [q - t * L * 0.5, q - t * L * 0.08 + sv * W * 0.5, q + t * L * 0.5 - n * 0.02, q - t * L * 0.08 - sv * W * 0.5]
                faces.append((i, i + 1, i + 2, i + 3))
        me = bpy.data.meshes.new(f"folhas_{k}")
        me.from_pydata([tuple(v) for v in verts], [], faces)
        me.materials.append(folha)
        c.objects.link(bpy.data.objects.new(f"folhas_{k}", me))
        protos.append(c)
    return protos


def _instancia(protos, colecao, x, y, s, rot, k):
    e = bpy.data.objects.new("arv", None)
    e.instance_type = "COLLECTION"
    e.instance_collection = protos[k % len(protos)]
    e.location = (x, y, 0.0)
    e.rotation_euler = (0, 0, rot)
    e.scale = (s, s, s)
    colecao.objects.link(e)


def build_city(scene, entorno, collection, tower_half=(14.0, 9.0), arvores_hero=()):
    """entorno: caixas do hero no Blender [(x0,y0,z0,x1,y1,z1,mat)]. Retorna estatísticas para o log."""
    fach = mat_fachada()
    chao = mat_chao()
    grama = mat_simples("grama", "#55613a", "#6f7a45", 0.25, 0.95)
    morro = mat_simples("morro", "#4d5a3c", "#68704e", 0.003, 0.95)
    rnd = _rng(20261126)

    # 1. Quadras do hero: mesma posição; ocupação do grid
    hero = _Boxes()
    ocupadas = set()
    for x0, y0, z0, x1, y1, z1, m in entorno:
        if m != "quadra":
            continue
        cx, cy = (x0 + x1) / 2, (y0 + y1) / 2
        ocupadas.add((round(cx / GRID), round((cy - OFF_Y) / GRID)))
        hero.add(x0, y0, z0, x1, y1, z1, rnd())
    hero.obj("cidade_hero", fach, collection)
    gxs = [k[0] for k in ocupadas] or [0]
    gys = [k[1] for k in ocupadas] or [0]
    hero_rect = (min(gxs), min(gys), max(gxs), max(gys))

    # 2. Quadras novas
    polos = [(1250.0, 900.0, 520.0), (-1500.0, 1300.0, 600.0), (700.0, -1700.0, 500.0)]  # (x, y, raio): skyline
    cid = _Boxes()
    nb = 0
    praca = []
    for gx in range(-RAIO_CELULAS, RAIO_CELULAS + 1):
        for gy in range(-RAIO_CELULAS, RAIO_CELULAS + 1):
            cx, cy = gx * GRID, gy * GRID + OFF_Y
            dist = math.hypot(cx, cy)
            if dist > RAIO_CELULAS * GRID:
                continue
            if abs(gx) <= 1 and abs(gy) <= 1:
                continue  # lote da torre
            if (gx, gy) in ocupadas:
                continue
            if hero_rect[0] <= gx <= hero_rect[2] and hero_rect[1] <= gy <= hero_rect[3]:
                praca.append((cx, cy))  # vão do hero (praça diante da torre): fica praça
                continue
            if rnd() < 0.06:
                praca.append((cx, cy))  # pracinhas espalhadas
                continue
            polo = max((max(0.0, 1 - math.hypot(cx - px, cy - py) / pr) for px, py, pr in polos), default=0.0)
            n = 1 if dist > 1500 else (2 if rnd() < 0.5 else 4)
            lotes = [(cx, cy, 13.0)] if n == 1 else ([(cx - 7, cy, 6.0), (cx + 7, cy, 6.0)] if n == 2 else [(cx + sx * 7, cy + sy * 7, 6.0) for sx in (-1, 1) for sy in (-1, 1)])
            for lx, ly, half in lotes:
                andares = 2 + int(rnd() ** 2.2 * 10)
                if rnd() < 0.06 + 0.6 * polo:
                    andares = 12 + int(rnd() * (14 + 22 * polo))
                h = andares * 3.0 + 1.0
                w = half * (0.7 + rnd() * 0.3) if n > 1 else half * (0.75 + rnd() * 0.25)
                d = half * (0.7 + rnd() * 0.3) if n > 1 else half * (0.75 + rnd() * 0.25)
                r = rnd()
                if andares >= 12 and rnd() < 0.4:  # escalonamento no topo
                    hb = h * (0.6 + rnd() * 0.2)
                    cid.add(lx - w, ly - d, 0, lx + w, ly + d, hb, r)
                    cid.add(lx - w * 0.72, ly - d * 0.72, hb, lx + w * 0.72, ly + d * 0.72, h, r)
                else:
                    cid.add(lx - w, ly - d, 0, lx + w, ly + d, h, r)
                if andares >= 6:  # casa de máquinas
                    cid.add(lx - 2.2, ly - 1.6, h, lx + 2.2, ly + 1.6, h + 2.6, r)
                nb += 1
    cid.obj("cidade", fach, collection)

    # 3. Chão, praças, árvores
    bm = bmesh.new()
    bmesh.ops.create_grid(bm, x_segments=1, y_segments=1, size=12000)
    me = bpy.data.meshes.new("chao_cidade")
    bm.to_mesh(me)
    bm.free()
    me.materials.append(chao)
    o = bpy.data.objects.new("chao_cidade", me)
    collection.objects.link(o)
    gr = _Boxes()
    for cx, cy in praca:
        gr.add(cx - 16, cy - 16, 0, cx + 16, cy + 16, 0.03, 0.0)
    gr.obj("pracas", grama, collection)

    protos = _arvores_prototipos(collection)
    # Árvores detalhadas perto da torre (sem consumir o rnd() da cidade: a cidade continua a mesma).
    det = _arvores_detalhadas() if ARVORE_DETALHE[0] else None

    def perto(x, y):
        return det if det and math.hypot(x, y) < R_DETALHE else protos

    arv = bpy.data.collections.new("arvores")
    collection.children.link(arv)
    na = 0
    hx, hy = tower_half
    for x, y in arvores_hero:
        rot, k = rnd() * 6.28, int(rnd() * 3)
        # A fileira do hero na fachada norte fica a ~2,7 m da laje do 1º pavimento (5,1 m): de perto, a copa das árvores
        # altas atravessava a marquise. Lá vai a árvore baixa (copa abaixo da laje); posição e sorteio continuam iguais.
        if det and max(abs(x) - hx, abs(y) - hy) < 4.0:
            k = 2
        _instancia(perto(x, y), arv, x, y, 1.0, rot, k)
        na += 1
    # calçadas até 900 m
    R = 900.0
    for k in range(-int(R // GRID) - 1, int(R // GRID) + 2):
        lx = k * GRID + GRID / 2
        ly = k * GRID + OFF_Y + GRID / 2
        t = -R
        while t < R:
            for side in (-7.2, 7.2):
                for x, y in ((lx + side, t), (t, ly + side)):
                    if math.hypot(x, y) < R and rnd() > 0.3 and not (abs(x) < 60 and abs(y) < 60):
                        _instancia(protos, arv, x, y, 0.8 + rnd() * 0.5, rnd() * 6.28, int(rnd() * 3))
                        na += 1
            t += 10.0 + rnd() * 4
    for cx, cy in praca:
        if math.hypot(cx, cy) > 1400:
            continue
        for _ in range(22):
            _instancia(protos, arv, cx + (rnd() - 0.5) * 30, cy + (rnd() - 0.5) * 30, 0.8 + rnd() * 0.6, rnd() * 6.28, int(rnd() * 3))
            na += 1
    # lote da torre: jardim em volta (fora da projeção da torre e das sacadas)
    for _ in range(70):
        x, y = (rnd() - 0.5) * 120, (rnd() - 0.5) * 120
        if abs(x) < hx + 8 and abs(y) < hy + 8:
            continue
        _instancia(perto(x, y), arv, x, y, 0.7 + rnd() * 0.5, rnd() * 6.28, int(rnd() * 3))
        na += 1
    gl = _Boxes()
    for sx, sy in ((-1, -1), (-1, 1), (1, -1), (1, 1)):
        gl.add(min(sx * (hx + 6), sx * 62), min(sy * (hy + 6), sy * 62), 0, max(sx * (hx + 6), sx * 62), max(sy * (hy + 6), sy * 62), 0.025, 0.0)
    gl.obj("jardim_torre", grama, collection)

    # 4. Morros: anel de 3,5 a 9 km, silhueta suave e determinística
    bm = bmesh.new()
    A, Rn = 180, 8
    rows = []
    for i in range(Rn):
        rr = 3500 + (9000 - 3500) * i / (Rn - 1)
        row = []
        for j in range(A):
            a = 2 * math.pi * j / A
            hgt = (math.sin(a * 3 + 1.3) * 0.5 + math.sin(a * 7 + 0.4) * 0.3 + math.sin(a * 13 + 2.1) * 0.2 + 1.0) * 0.5
            env = min(1.0, max(0.0, (rr - 3500) / 2500))
            row.append(bm.verts.new((math.sin(a) * rr, math.cos(a) * rr, (60 + 220 * hgt) * env)))
        rows.append(row)
    for i in range(Rn - 1):
        for j in range(A):
            bm.faces.new((rows[i][j], rows[i][(j + 1) % A], rows[i + 1][(j + 1) % A], rows[i + 1][j]))
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    me = bpy.data.meshes.new("morros")
    bm.to_mesh(me)
    bm.free()
    for pl in me.polygons:
        pl.use_smooth = True
    me.materials.append(morro)
    o = bpy.data.objects.new("morros", me)
    collection.objects.link(o)
    stats = {"predios_novos": nb, "pracas": len(praca), "arvores": na}
    if NOITE[0]:
        stats["postes"] = _postes(collection, _rng(777))  # semente própria: a cidade da noite é a mesma do dia
    return stats


# ------------------------------------------------------------------ céu
def setup_sky(scene, sol, altitude, strength=0.2, aerosol=0.6):
    """Céu físico (Multiple Scattering) com o sol na mesma direção da lâmpada (o disco fica com a lâmpada).
    sun_rotation 0 = sol ao norte (+Y), positivo para leste (conferido no Blender 5.3)."""
    sx, sy, sz = sol  # já nos eixos do Blender
    SKY.update(
        el=math.asin(max(-1.0, min(1.0, sz))),
        rot=math.atan2(sx, sy),
        alt=max(0.0, altitude),
        aerosol=aerosol,
        strength=strength,
    )
    world = bpy.data.worlds.new("ceu")
    scene.world = world
    try:
        world.use_nodes = True
    except Exception:
        pass
    nt = world.node_tree
    nt.nodes.clear()
    g = _G(nt)
    out = g.new("ShaderNodeOutputWorld")
    bg = g.new("ShaderNodeBackground")
    sky = _sky_node(g)
    g.put(bg.inputs["Color"], sky.outputs["Color"])
    bg.inputs["Strength"].default_value = strength
    g.put(out.inputs["Surface"], bg.outputs["Background"])
    return world


def setup_hdri(scene, path, strength=1.0, rot_deg=0.0):
    """Teste da D3 (alternativa descartada): HDRI urbano como fundo e luz."""
    world = bpy.data.worlds.new("hdri")
    scene.world = world
    try:
        world.use_nodes = True
    except Exception:
        pass
    nt = world.node_tree
    nt.nodes.clear()
    g = _G(nt)
    out = g.new("ShaderNodeOutputWorld")
    bg = g.new("ShaderNodeBackground")
    env = g.new("ShaderNodeTexEnvironment")
    env.image = bpy.data.images.load(path, check_existing=True)
    tc = g.new("ShaderNodeTexCoord")
    mp = g.new("ShaderNodeMapping")
    mp.inputs["Rotation"].default_value = (0, 0, math.radians(rot_deg))
    g.put(mp.inputs["Vector"], tc.outputs["Generated"])
    g.put(env.inputs["Vector"], mp.outputs["Vector"])
    g.put(bg.inputs["Color"], env.outputs["Color"])
    bg.inputs["Strength"].default_value = strength
    g.put(out.inputs["Surface"], bg.outputs["Background"])
    return world

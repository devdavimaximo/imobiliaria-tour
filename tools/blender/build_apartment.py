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

EXPOSICAO = 1.1  # interior de dia com a luz entrando pelas janelas (AgX)
FILL_W_M2 = 4.0  # preenchimento no forro (W por m² de ambiente)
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
    "marmore": ("marble_01", 1.6, None),
    "freijo": ("oak_veneer_01", 1.4, None),
    "teca": ("oak_veneer_01", 1.4, "#8a5a36"),
    "linho": ("rough_linen", 0.7, "=#e6dfd2"),
    "boucle": ("wool_boucle", 0.6, "=#e9e2d5"),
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
        box(nm + "_manta", fx0, y + 0.5, fz0, fx1, y + 0.53, fz1, "tricot", bevel=0.01)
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
        ellipsoid(nm, cx, y + 0.2, cz, 0.22, 0.2, 0.22, "papel")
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
        ex0, ez0, ex1, ez1 = lado_rect((x0, z0, x1, z1), wall, 0.015)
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
    elif k == "toalha":
        for i in range(3):
            box(nm + f"_{i}", x0, y + i * 0.06, z0, x1, y + i * 0.06 + 0.055, z1, "felpa", bevel=0.02)
    else:
        print("[apto] proc desconhecida:", k)


# ------------------------------------------------------------------ montagem
def build(d):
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
    ent = {}
    for bx in d["entorno"]:
        ent.setdefault(bx["m"], []).append([bx["x0"], bx["y0"], bx["z0"], bx["x1"], bx["y1"], bx["z1"]])
    for m, boxes in ent.items():
        boxes_obj("entorno_" + m, boxes, m, "entorno")
    boxes_obj("chao", [[-1500, -0.2, -1500, 1500, 0, 1500]], "chao", "entorno")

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


def setup_light(scene, d):
    world = bpy.data.worlds.new("ceu_dia")
    scene.world = world
    nt = use_nodes(world)
    nt.nodes.clear()
    out = nt.nodes.new("ShaderNodeOutputWorld")
    bg = nt.nodes.new("ShaderNodeBackground")
    bg.inputs["Strength"].default_value = 1.6
    tc = nt.nodes.new("ShaderNodeTexCoord")
    sep = nt.nodes.new("ShaderNodeSeparateXYZ")
    nt.links.new(tc.outputs["Generated"], sep.inputs[0])

    def ramp(a, b_, c0, c1):
        r = nt.nodes.new("ShaderNodeMapRange")
        r.clamp = True
        r.inputs["From Min"].default_value = a
        r.inputs["From Max"].default_value = b_
        nt.links.new(sep.outputs["Z"], r.inputs["Value"])
        mx = nt.nodes.new("ShaderNodeMix")
        mx.data_type = "RGBA"
        nt.links.new(r.outputs["Result"], mx.inputs["Factor"])
        if isinstance(c0, tuple):
            mx.inputs["A"].default_value = c0
        else:
            nt.links.new(c0, mx.inputs["A"])
        mx.inputs["B"].default_value = c1
        return mx.outputs["Result"]

    low = ramp(-0.3, 0.0, lin("#7d776d"), lin("#dfe6ec"))
    sky = ramp(0.0, 0.8, low, lin("#7aa0cc"))
    nt.links.new(sky, bg.inputs["Color"])
    nt.links.new(bg.outputs["Background"], out.inputs["Surface"])

    s = bpy.data.lights.new("sol", type="SUN")
    s.energy = 4.2
    s.angle = math.radians(0.6)
    s.color = (1.0, 0.95, 0.88)
    o = bpy.data.objects.new("sol", s)
    sd = d["sol"]
    o.rotation_euler = b(sd[0], sd[1], sd[2]).normalized().to_track_quat("Z", "Y").to_euler()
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
    vs.exposure = EXPOSICAO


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
    samples = int(args.get("samples", "48" if modo == "preview" else "512"))
    res = int(args.get("res", "1536" if modo == "preview" else "8192"))
    force = args.get("force") == "true"
    nos = [n for n in d["nos"] if "nos" not in args or n["id"] in args["nos"].split(",")]

    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene = bpy.context.scene
    device = setup_device(scene)
    t0 = time.time()
    log = build(d)
    setup_light(scene, d)
    setup_render(scene, samples, res)
    print(f"[apto] Blender {bpy.app.version_string}, {device}; montado em {time.time() - t0:.1f} s; {len(log)} peças; provisórias: {d['provisorias']}")
    os.makedirs(out, exist_ok=True)
    with open(os.path.join(out, f"pecas_{modo}.json"), "w", encoding="utf-8") as fh:
        json.dump(log, fh, ensure_ascii=False, indent=1)
    if "blend" in args:
        bpy.ops.wm.save_as_mainfile(filepath=os.path.abspath(args["blend"]))

    tempos = {}
    sufixo = f"dia_{d['faixa']}" + ("_preview" if modo == "preview" else "")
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
        tempos[n["id"]] = round(time.time() - t1)
        print(f"[apto] {n['id']}: {tempos[n['id']]} s → {path}")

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

    with open(os.path.join(out, f"tempos_{modo}.json"), "w", encoding="utf-8") as fh:
        json.dump({"blender": bpy.app.version_string, "device": device, "samples": samples, "res": res, "segundos": tempos}, fh)


main()

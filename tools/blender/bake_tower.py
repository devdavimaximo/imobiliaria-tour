"""
npm run bake, passo 2. Roda headless:

    blender -b --factory-startup -noaudio -P tools/blender/bake_tower.py -- --in=bake/scene.json --out=bake [--samples=256]

Bake por PROJEÇÃO (sem UV): a torre é feita só de caixas alinhadas aos eixos, então cada face lê a luz de uma de
6 vistas ortográficas (src/tower/geometry.ts → bakeLayout). Para cada vista:
- light_<id>.png: irradiância (sol de fim de tarde + céu + rebote colorido). Truque do Light Path: o raio da câmera vê
  um difuso BRANCO (a imagem é a luz que chega, sem o albedo), os raios secundários veem o albedo real (o rebote
  sai tingido). Codificado em sRGB 8 bits; o site multiplica pelo albedo × LIGHT.gain.
- depth_<id>.png: distância da superfície mais próxima ao longo da vista (0..1 no intervalo s0..s1), linear,
  1 amostra, sem filtro — o site compara com a do fragmento para saber se a face é a visível.
- Só a torre aparece para a câmera; entorno e chão fazem sombra e rebatem luz. Guarda-corpos de vidro ficam fora.
Mais ground.png: vista de topo só do chão (torre e quadras invisíveis para a câmera, mas fazendo sombra).
Eixos: three (x, y, z) → Blender (x, −z, y).
"""
import json
import math
import sys
import time

import bpy
from mathutils import Color, Matrix, Vector


def parse_args():
    argv = sys.argv[sys.argv.index("--") + 1 :] if "--" in sys.argv else []
    out = {}
    for a in argv:
        k, _, v = a.lstrip("-").partition("=")
        out[k] = v or "true"
    return out


def b(v):
    return Vector((v[0], -v[2], v[1]))


def lin(hexstr):
    h = hexstr.lstrip("#")
    c = Color()
    c.r, c.g, c.b = (int(h[k : k + 2], 16) / 255 for k in (0, 2, 4))
    c = c.from_srgb_to_scene_linear()
    return (c.r, c.g, c.b, 1.0)


def setup_device(scene):
    scene.render.engine = "CYCLES"
    prefs = bpy.context.preferences.addons["cycles"].preferences
    for kind in ("OPTIX", "CUDA", "HIP", "ONEAPI", "METAL"):
        try:
            prefs.compute_device_type = kind
        except TypeError:
            continue
        prefs.get_devices()
        gpus = [d for d in prefs.devices if d.type == kind]
        if gpus:
            for d in prefs.devices:
                d.use = d.type == kind
            scene.cycles.device = "GPU"
            return f"GPU {kind}: " + ", ".join(d.name for d in gpus)
    scene.cycles.device = "CPU"
    return "CPU"


def use_nodes(idblock):
    try:
        idblock.use_nodes = True
    except Exception:
        pass
    return idblock.node_tree


def bake_material(name, albedo):
    """Raio da câmera → difuso branco (irradiância); demais raios → albedo real."""
    m = bpy.data.materials.new(name)
    nt = use_nodes(m)
    nt.nodes.clear()
    out = nt.nodes.new("ShaderNodeOutputMaterial")
    lp = nt.nodes.new("ShaderNodeLightPath")
    real = nt.nodes.new("ShaderNodeBsdfDiffuse")
    real.inputs["Color"].default_value = lin(albedo)
    white = nt.nodes.new("ShaderNodeBsdfDiffuse")
    white.inputs["Color"].default_value = (1, 1, 1, 1)
    mix = nt.nodes.new("ShaderNodeMixShader")
    nt.links.new(lp.outputs["Is Camera Ray"], mix.inputs["Fac"])
    nt.links.new(real.outputs["BSDF"], mix.inputs[1])
    nt.links.new(white.outputs["BSDF"], mix.inputs[2])
    nt.links.new(mix.outputs["Shader"], out.inputs["Surface"])
    return m


def depth_material():
    """Emissão = (posição · eixo − s0) / (s1 − s0); eixo e intervalo trocados a cada vista."""
    m = bpy.data.materials.new("profundidade")
    nt = use_nodes(m)
    nt.nodes.clear()
    out = nt.nodes.new("ShaderNodeOutputMaterial")
    geo = nt.nodes.new("ShaderNodeNewGeometry")
    dotn = nt.nodes.new("ShaderNodeVectorMath")
    dotn.operation = "DOT_PRODUCT"
    rng = nt.nodes.new("ShaderNodeMapRange")
    rng.clamp = True
    em = nt.nodes.new("ShaderNodeEmission")
    nt.links.new(geo.outputs["Position"], dotn.inputs[0])
    nt.links.new(dotn.outputs["Value"], rng.inputs["Value"])
    nt.links.new(rng.outputs["Result"], em.inputs["Color"])
    nt.links.new(em.outputs["Emission"], out.inputs["Surface"])
    return m, dotn, rng


def boxes_mesh(name, boxes):
    verts, faces = [], []
    for bx in boxes:
        x0, y0, z0, x1, y1, z1 = bx["x0"], bx["y0"], bx["z0"], bx["x1"], bx["y1"], bx["z1"]
        i = len(verts)
        for x, y, z in ((x0, y0, z0), (x1, y0, z0), (x1, y1, z0), (x0, y1, z0), (x0, y0, z1), (x1, y0, z1), (x1, y1, z1), (x0, y1, z1)):
            verts.append((x, -z, y))
        for f in ((0, 3, 2, 1), (4, 5, 6, 7), (0, 1, 5, 4), (2, 3, 7, 6), (1, 2, 6, 5), (0, 4, 7, 3)):
            faces.append(tuple(i + k for k in f))
    me = bpy.data.meshes.new(name)
    me.from_pydata(verts, [], faces)
    me.update()
    ob = bpy.data.objects.new(name, me)
    bpy.context.scene.collection.objects.link(ob)
    return ob


def setup_world(scene, light):
    world = bpy.data.worlds.new("ceu")
    scene.world = world
    nt = use_nodes(world)
    nt.nodes.clear()
    out = nt.nodes.new("ShaderNodeOutputWorld")
    bg = nt.nodes.new("ShaderNodeBackground")
    bg.inputs["Strength"].default_value = light["skyStrength"]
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

    low = ramp(-0.25, 0.0, lin(light["skyGround"]), lin(light["skyHorizon"]))
    sky = ramp(0.0, 0.7, low, lin(light["skyZenith"]))
    nt.links.new(sky, bg.inputs["Color"])
    nt.links.new(bg.outputs["Background"], out.inputs["Surface"])


def setup_sun(scene, sun, light):
    d = bpy.data.lights.new("sol", type="SUN")
    d.energy = light["sunStrength"]
    d.angle = math.radians(light["sunAngleDeg"])
    r, g, bl, _ = lin(light["sunColor"])
    d.color = (r, g, bl)
    o = bpy.data.objects.new("sol", d)
    o.rotation_euler = b(sun).normalized().to_track_quat("Z", "Y").to_euler()
    scene.collection.objects.link(o)


def place_camera(cam, u, v, d, uc, vc, s_far, scale, w, h, scene):
    U, V, D = b(u), b(v), b(d)
    rot = Matrix(((U.x, V.x, D.x), (U.y, V.y, D.y), (U.z, V.z, D.z)))
    center = U * uc + V * vc + D * s_far
    cam.matrix_world = Matrix.Translation(center) @ rot.to_4x4()
    cam.data.type = "ORTHO"
    cam.data.ortho_scale = scale
    cam.data.sensor_fit = "AUTO"
    scene.render.resolution_x = w
    scene.render.resolution_y = h
    scene.render.resolution_percentage = 100


def render(scene, path):
    scene.render.filepath = path
    bpy.ops.render.render(write_still=True)


def main():
    args = parse_args()
    samples = int(args.get("samples", "256"))
    only = set(args["only"].split(",")) if "only" in args else None
    with open(args["in"], encoding="utf-8") as f:
        data = json.load(f)
    out = args["out"]

    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene = bpy.context.scene
    device = setup_device(scene)
    print(f"[bake] Blender {bpy.app.version_string}, {device}, {samples} amostras, cena {data['hash']}")

    albedo, light = data["albedo"], data["light"]
    tower, entorno = [], []
    by = {}
    for bx in data["tower"]:
        if bx["m"] == "guarda":
            continue
        by.setdefault(("t", bx["m"]), []).append(bx)
    for bx in data["entorno"]:
        by.setdefault(("e", bx["m"]), []).append(bx)
    for (kind, mat), boxes in by.items():
        ob = boxes_mesh(f"{kind}:{mat}", boxes)
        ob.data.materials.append(bake_material(mat, albedo[mat]))
        (tower if kind == "t" else entorno).append(ob)
    g = bpy.data.meshes.new("chao")
    g.from_pydata([(-1500, -1500, 0), (1500, -1500, 0), (1500, 1500, 0), (-1500, 1500, 0)], [], [(0, 1, 2, 3)])
    ground = bpy.data.objects.new("chao", g)
    scene.collection.objects.link(ground)
    g.materials.append(bake_material("chao", albedo["chao"]))

    setup_world(scene, light)
    setup_sun(scene, data["sun"], light)
    cam_data = bpy.data.cameras.new("cam")
    cam = bpy.data.objects.new("cam", cam_data)
    scene.collection.objects.link(cam)
    scene.camera = cam

    scene.view_settings.view_transform = "Standard"
    scene.view_settings.look = "None"
    scene.view_settings.exposure = 0
    scene.view_settings.gamma = 1
    img = scene.render.image_settings
    img.file_format = "PNG"
    img.color_mode = "RGB"
    img.color_depth = "8"
    cy = scene.cycles

    def light_mode():
        scene.view_layers[0].material_override = None
        scene.view_settings.view_transform = "Standard"
        cy.samples = samples
        cy.use_denoising = True
        cy.max_bounces = 6
        cy.diffuse_bounces = 4
        cy.filter_width = 1.2
        scene.render.film_transparent = False

    dmat, dotn, rng = depth_material()

    def depth_mode(view):
        scene.view_layers[0].material_override = dmat
        scene.view_settings.view_transform = "Raw"
        cy.samples = 1
        cy.use_denoising = False
        cy.max_bounces = 0
        cy.filter_width = 0.01
        dotn.inputs[1].default_value = b(view["d"])
        rng.inputs["From Min"].default_value = view["s0"]
        rng.inputs["From Max"].default_value = view["s1"]

    t0 = time.time()
    for view in data["layout"]["views"]:
        if only and view["id"] not in only:
            continue
        for o in tower:
            o.visible_camera = True
        for o in entorno + [ground]:
            o.visible_camera = False
        uc, vc = (view["u0"] + view["u1"]) / 2, (view["v0"] + view["v1"]) / 2
        span = view["s1"] - view["s0"]
        place_camera(cam, view["u"], view["v"], view["d"], uc, vc, view["s1"] + 5, max(view["u1"] - view["u0"], view["v1"] - view["v0"]), view["w"], view["h"], scene)
        cam_data.clip_start = 0.5
        cam_data.clip_end = span + 10
        light_mode()
        render(scene, f"{out}/light_{view['id']}.png")
        depth_mode(view)
        render(scene, f"{out}/depth_{view['id']}.png")
        print(f"[bake] vista {view['id']} {view['w']}x{view['h']} ({time.time() - t0:.0f} s)")

    if not only or "ground" in only:
        gr = data["ground"]
        for o in tower + entorno:
            o.visible_camera = False
        ground.visible_camera = True
        place_camera(cam, (1, 0, 0), (0, 0, -1), (0, 1, 0), gr["cx"], -gr["cz"], 400, gr["size"], gr["px"], gr["px"], scene)
        cam_data.clip_start = 1
        cam_data.clip_end = 500
        light_mode()
        render(scene, f"{out}/ground.png")
        print(f"[bake] chão {gr['px']}px ({time.time() - t0:.0f} s)")

    with open(f"{out}/bake-info.json", "w", encoding="utf-8") as f:
        json.dump({"blender": bpy.app.version_string, "device": device, "samples": samples, "seconds": round(time.time() - t0)}, f)


main()

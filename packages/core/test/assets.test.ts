import { describe, expect, it } from "vitest";
import { AssetManifest, assetFileAllowed, assetPreviewAllowed, checkAssetCode } from "../src/assets.js";

const ok = (src: string, more: Record<string, string> = {}) => checkAssetCode({ "build.py": src, ...more });
const whats = (src: string) => ok(src).map((p) => p.what);

describe("resource code check", () => {
  it("lets plain modelling code through", () => {
    const src = `import bpy, bmesh, math, random
from mathutils import Vector
from bitpull_film import geo, anim
import parts

def build(name="Fox", color=(1, 0.4, 0.1)):
    bpy.ops.mesh.primitive_uv_sphere_add(radius=1)
    body = bpy.context.active_object
    body.name = f"{name}-body"
    mat = bpy.data.materials.new(name + " fur")
    mat.diffuse_color = (*color, 1)
    bm = bmesh.new()
    bmesh.ops.create_cube(bm, size=1)
    tex = bpy.data.images.load(geo.asset_file("files/fur.png"))
    text = "Hello"  # a variable called text is fine
    for i in range(3):
        anim.bounce(body, start=i * 10, height=math.sin(i) + random.random())
    return body
`;
    expect(ok(src, { "parts.py": "import bpy\n" })).toEqual([]);
  });

  it("refuses files, other programs, the network and running code from text", () => {
    expect(whats("import os")).toContain("import:os");
    expect(ok("import bpy\nimport os\nx = 1\n")).toEqual([expect.objectContaining({ line: 2, what: "import:os" }), expect.objectContaining({ what: "name:os" })]);
    expect(whats("from bpy import (\n  types,\n  utils,\n)\n")).toContain("import:utils");
    expect(whats("import subprocess as s")).toContain("import:subprocess");
    expect(whats("from urllib import request")).toContain("import:urllib");
    expect(whats("from . import x")).toContain("import:.");
    expect(whats("from bpy import utils")).toContain("import:utils");
    expect(whats("x = open('/etc/hosts').read()")).toContain("name:open");
    expect(whats("exec('print(1)')")).toContain("name:exec");
    expect(whats("f = getattr(bpy, 'ops')")).toContain("name:getattr");
    expect(whats("bpy.ops.wm.save_as_mainfile()")).toEqual(expect.arrayContaining(["name:wm", "ops:wm"]));
    expect(whats("bpy.ops.script.python_file_run()")).toContain("ops:script");
    expect(whats("bpy.ops.render.render(write_still=True)")).toContain("ops:render");
    expect(whats("bpy.context.scene.render.filepath = '/tmp/x'")).toContain("name:filepath");
    expect(whats("bpy.data.texts['a'].as_module()")).toEqual(expect.arrayContaining(["name:texts", "name:as_module"]));
    expect(whats("d = o.driver_add('location', 0).driver\nd.expression = 'frame'")).toContain("name:expression");
    expect(whats("bpy.app.handlers.frame_change_pre.append(f)")).toEqual(expect.arrayContaining(["name:app", "name:handlers"]));
  });

  it("sees through the usual tricks", () => {
    expect(whats("x = ().__class__")).toContain("dunder");
    expect(whats("s = '__import__'")).toContain("text:__");
    expect(whats("n = tree.nodes.new('CompositorNodeOutputFile')")).toContain("text:OutputFile");
    expect(whats("n = tree.nodes.new('ShaderNodeScript')")).toContain("text:ShaderNodeScript");
    expect(whats("x = f\"{open('a')}\"")).toContain("name:open");
    expect(whats("o = bpy.ops\no.wm.quit_blender()")).toContain("name:wm");
    expect(whats("bpy.ops.\\\nwm.read_homefile()")).toContain("ops:wm");
    expect(whats("ｏpen('x')")).toContain("non_ascii_code");
    // In a comment or a plain string, a word is only a word.
    expect(ok("# do not open files\nname = 'open door'\n")).toEqual([]);
  });

  it("refuses badly named files and too much code", () => {
    expect(checkAssetCode({ "../x.py": "" }).map((p) => p.what)).toContain("code_file_name");
    expect(checkAssetCode({ "build.py": "x = 1\n".repeat(60_000) }).map((p) => p.what)).toContain("code_too_large");
  });
});

describe("resource folder", () => {
  it("knows which files a resource may carry", () => {
    expect(assetFileAllowed("files/fox.glb")).toBe(true);
    expect(assetFileAllowed("files/sky.hdr")).toBe(true);
    expect(assetFileAllowed("files/run.sh")).toBe(false);
    expect(assetFileAllowed("files/scene.blend")).toBe(false);
    expect(assetFileAllowed("files/../x.png")).toBe(false);
    expect(assetFileAllowed("other/x.png")).toBe(false);
    expect(assetPreviewAllowed("preview/front.webp")).toBe(true);
    expect(assetPreviewAllowed("preview/a/b.png")).toBe(false);
  });

  it("reads asset.json with its defaults", () => {
    const m = AssetManifest.parse({ name: "red-fox", title: "Red fox", description: "A low-poly fox that runs and jumps.", category: "character" });
    expect(m).toMatchObject({ license: "use-only", entry: "build.py", blender: "5.3", tags: [] });
    expect(AssetManifest.safeParse({ name: "Red Fox", title: "x", description: "short", category: "dragon" }).success).toBe(false);
  });
});

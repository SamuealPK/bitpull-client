import { describe, expect, it } from "vitest";
import { parseRequirements, requiredName, vendorPackages } from "../src/pyvendor.js";

// External Python packages for Python backends (gap analysis, 2026-12-11).
describe("Python packages", () => {
  it("reads requirements and dependency lines", () => {
    expect(parseRequirements("requests==2.32.3\n# x\n-r other.txt\nattrs[tests] >= 23\n")).toEqual([{ name: "requests", version: "2.32.3" }, { name: "attrs" }]);
    expect(requiredName("idna<4,>=2.5")).toBe("idna");
    expect(requiredName('PySocks!=1.5.7,>=1.5.6; extra == "socks"')).toBeNull();
    expect(requiredName('colorama; sys_platform == "win32"')).toBeNull();
  });
  it("vendors pure-Python wheels with their dependencies and refuses compiled ones", async () => {
    const { zipSync } = await import("./ziphelper.js");
    const wheels: Record<string, Buffer> = {
      "a.whl": zipSync({ "a/__init__.py": "import b\n", "a-1.0.dist-info/METADATA": "x", "a/data.bin": Buffer.from([0, 1, 2]) }),
      "b.whl": zipSync({ "b/__init__.py": "X = 1\n" }),
    };
    const http = (async (url: string) => {
      if (url.includes("/pypi/a/json")) return new Response(JSON.stringify({ info: { version: "1.0", requires_dist: ["b>=1", 'c; extra == "dev"'] }, urls: [{ filename: "a-1.0-py3-none-any.whl", url: "https://x/a.whl", packagetype: "bdist_wheel" }] }));
      if (url.includes("/pypi/b/json")) return new Response(JSON.stringify({ info: { version: "2.0", requires_dist: null }, urls: [{ filename: "b-2.0-py3-none-any.whl", url: "https://x/b.whl", packagetype: "bdist_wheel" }] }));
      if (url.includes("/pypi/np/json")) return new Response(JSON.stringify({ info: { version: "1" }, urls: [{ filename: "np-1-cp312-cp312-manylinux.whl", url: "https://x/np.whl", packagetype: "bdist_wheel" }] }));
      return new Response(new Uint8Array(wheels[url.split("/").pop()!]!));
    }) as typeof fetch;
    const r = await vendorPackages("a\n", { http });
    expect(r.packages).toEqual(["a==1.0", "b==2.0"]);
    expect(r.modules.map((m) => m.name).sort()).toEqual(["python_modules/a/__init__.py", "python_modules/a/data.bin", "python_modules/b/__init__.py"]);
    expect(r.modules.find((m) => m.name.endsWith("data.bin"))!.binary).toBe(true);
    await expect(vendorPackages("np\n", { http })).rejects.toThrow(/python_packages_compiled: np/);
  });
});

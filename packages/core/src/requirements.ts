/**
 * What BitPull needs on each kind of computer, marked required or optional, with the official,
 * non-interactive install commands. Published at /install.json for AI assistants and shown by
 * "bitpull doctor" together with what is actually installed.
 */

export type Os = "darwin" | "win32" | "linux";

export interface Requirement {
  id: "bitpull" | "account" | "docker" | "apple-container" | "gvisor" | "ollama" | "blender" | "lemonade" | "nvidia-driver" | "ai-tool";
  name: string;
  /** required: BitPull does not work without it. optional: unlocks the feature in `enables`. */
  level: "required" | "optional";
  enables: string;
  /** Free to use? Licence or terms worth knowing before installing. */
  terms: string;
  /** Needs administrator rights / a confirmation from the person. */
  needsAdmin: boolean;
  /** Commands an assistant can run, in order. `bitpull …` commands work once BitPull is installed. */
  install: string[];
  /** Command that succeeds (exit code 0) when the requirement is met. */
  check: string;
  docs: string;
  notes?: string;
}

const BITPULL_DOCS = "https://bitpull.cloud/llms.txt";

export function requirementsFor(os: Os, arch: "arm64" | "x64"): Requirement[] {
  const list: Requirement[] = [];
  list.push({
    id: "bitpull",
    name: "BitPull app",
    level: "required",
    enables: "everything: the desktop app, the background agent and the `bitpull` command",
    terms: "Free. Signed release builds from github.com/SamuealPK/bitpull-releases",
    needsAdmin: false,
    install:
      os === "win32"
        ? ["powershell -ExecutionPolicy Bypass -c \"irm https://bitpull.cloud/install.ps1 | iex\""]
        : ["curl -fsSL https://bitpull.cloud/install.sh | sh"],
    check: "bitpull version",
    docs: BITPULL_DOCS,
    notes: "The scripts download the latest release, verify its SHA-256 against /install.json and install it for the current user.",
  });
  list.push({
    id: "account",
    name: "BitPull account login",
    level: "required",
    enables: "using the network and lending this computer",
    terms: "Free plan available; paid plans optional.",
    needsAdmin: false,
    install: ["bitpull login --device"],
    check: "bitpull status --json",
    docs: BITPULL_DOCS,
    notes: "Prints a code and a link. The PERSON must open the link and approve; an assistant must never approve it or ask for the password.",
  });

  const docker: Requirement = {
    id: "docker",
    name: os === "linux" ? "Docker Engine" : "Docker Desktop",
    level: "optional",
    enables: "lending CPU and memory: other users' build, test and script jobs in an isolated sandbox",
    terms: os === "linux" ? "Docker Engine is open source (Apache-2.0)." : "Docker Desktop is free for personal use, education and small businesses (under 250 employees and $10M revenue); larger companies need a paid subscription. From app 0.1.64, Podman Desktop (podman-desktop.io, Apache-2.0, free for everyone) works instead when Docker is not installed (winget install -e --id RedHat.Podman-Desktop on Windows, brew install --cask podman-desktop on macOS; then start its machine).",
    needsAdmin: true,
    install:
      os === "win32"
        ? [
            "winget install -e --id Docker.DockerDesktop --accept-package-agreements --accept-source-agreements",
            "start \"\" \"C:\\Program Files\\Docker\\Docker\\Docker Desktop.exe\"",
          ]
        : os === "darwin"
          ? [
              `curl -fL -o /tmp/Docker.dmg https://desktop.docker.com/mac/main/${arch === "arm64" ? "arm64" : "amd64"}/Docker.dmg`,
              "sudo hdiutil attach /tmp/Docker.dmg",
              "sudo /Volumes/Docker/Docker.app/Contents/MacOS/install --accept-license --user=$USER",
              "sudo hdiutil detach /Volumes/Docker",
              "open -a Docker",
            ]
          : // Rootless Docker (2026-12-07): other people's jobs run only in a sandbox that does not share the
            // kernel with root's power, and the docker group would be worth root for every program of the person.
            [
              "curl -fsSL https://get.docker.com | sudo sh",
              "sudo apt-get install -y uidmap || sudo dnf install -y shadow-utils",
              "dockerd-rootless-setuptool.sh install",
              "docker context use rootless",
              "sudo loginctl enable-linger $USER",
            ],
    check: "docker info --format {{.ServerVersion}}",
    docs: os === "win32" ? "https://docs.docker.com/desktop/setup/install/windows-install/" : os === "darwin" ? "https://docs.docker.com/desktop/setup/install/mac-install/" : "https://docs.docker.com/engine/install/",
    notes:
      os === "win32"
        ? "Needs WSL 2 (installed by Docker Desktop; may require a restart). The Windows user must be in the docker-users group. Then run `bitpull doctor` again."
        : os === "linux"
          ? "Rootless Docker: BitPull lends container jobs to other people on Linux only with rootless Docker, gVisor or Kata (plain Docker shares the computer's kernel with root's power, so it runs only your own jobs). Do not add your user to the docker group. GPU jobs with rootless Docker need NVIDIA's container toolkit with no-cgroups = true."
          : undefined,
  };
  list.push(docker);

  if (os === "darwin" && arch === "arm64") {
    list.push({
      id: "apple-container",
      name: "Apple Container",
      level: "optional",
      enables: "stronger isolation for container jobs: each job in its own lightweight virtual machine (alternative to Docker)",
      terms: "Free, open source (Apache-2.0), by Apple. Needs macOS 26 or later.",
      needsAdmin: true,
      install: ["open https://github.com/apple/container/releases/latest", "# install the signed .pkg, then: container system start"],
      check: "container --version",
      docs: "https://github.com/apple/container",
    });
  }

  if (os === "linux") {
    list.push({
      id: "gvisor",
      name: "gVisor (runsc)",
      level: "optional",
      enables: "lending container jobs to other people with Docker as it is (not rootless): gVisor gives each job its own kernel, so it does not share yours",
      terms: "Free, open source (Apache-2.0), by Google.",
      needsAdmin: true,
      install: [
        "curl -fsSL https://gvisor.dev/archive.key | sudo gpg --dearmor -o /usr/share/keyrings/gvisor-archive-keyring.gpg",
        'echo "deb [arch=$(dpkg --print-architecture) signed-by=/usr/share/keyrings/gvisor-archive-keyring.gpg] https://storage.googleapis.com/gvisor/releases release main" | sudo tee /etc/apt/sources.list.d/gvisor.list',
        "sudo apt-get update && sudo apt-get install -y runsc",
        "sudo runsc install && sudo systemctl reload docker",
      ],
      check: "runsc --version",
      docs: "https://gvisor.dev/docs/user_guide/install/",
      notes: "Debian and Ubuntu commands; other systems: see the docs. BitPull uses it by itself once Docker lists it (docker info).",
    });
  }

  list.push({
    id: "ollama",
    name: "Ollama",
    level: "optional",
    enables: "lending open AI models for text, code, vision, OCR, translation and embeddings",
    terms: "Free, open source (MIT).",
    needsAdmin: os !== "win32",
    install:
      os === "win32"
        ? ["winget install -e --id Ollama.Ollama --accept-package-agreements --accept-source-agreements"]
        : ["curl -fsSL https://ollama.com/install.sh | sh"],
    check: "ollama --version",
    docs: "https://docs.ollama.com",
    notes: "Then download a model the computer can run: `bitpull doctor` lists the catalogue with sizes and memory needs; `bitpull pull <model>`.",
  });

  // Blender for the person's own video renders (2026-12-09): the official build for this computer, when there is one.
  const blenderBuild = os === "darwin" ? (arch === "arm64" ? "macos-arm64.dmg" : null) : os === "win32" ? `windows-${arch === "arm64" ? "arm64" : "x64"}.msi` : arch === "x64" ? "linux-x64.tar.xz" : null;
  if (blenderBuild) {
    list.push({
      id: "blender",
      name: "Blender 5.3",
      level: "optional",
      enables: "rendering your own videos and Blender scenes on this computer, free (lending does not need it: other people's renders run in Docker)",
      terms: "Free, open source (GPL).",
      needsAdmin: os !== "darwin",
      install:
        os === "win32"
          ? ["winget install -e --id BlenderFoundation.Blender --accept-package-agreements --accept-source-agreements"]
          : os === "darwin"
            ? ["brew install --cask blender", "open -a Blender   # once, by the person: macOS lets other programs use it only after this first opening"]
            : ["sudo snap install blender --classic"],
      check: os === "darwin" ? "test -x /Applications/Blender.app/Contents/MacOS/Blender" : "blender --version",
      docs: `https://download.blender.org/release/Blender5.3/blender-5.3.1-${blenderBuild}`,
      notes: "The BitPull app's \"Set up this computer\" downloads the build made for this computer (Apple silicon, Windows x64 or ARM). There is no Blender 5 build for Intel Macs or Linux on ARM: renders there use BitPull's Docker image.",
    });
  }

  const lemonadeOk = (os === "darwin" && arch === "arm64") || (os !== "darwin" && arch === "x64");
  if (lemonadeOk) {
    list.push({
      id: "lemonade",
      name: "Image, speech and music engine (Lemonade)",
      level: "optional",
      enables: "lending open models for image generation, speech-to-text, text-to-speech, music, reranking and upscaling",
      terms: "Free, open source (Apache-2.0). Installed inside BitPull's own folder.",
      needsAdmin: false,
      install: ["bitpull install lemonade"],
      check: "bitpull doctor --json",
      docs: "https://github.com/lemonade-sdk/lemonade",
      notes: os === "darwin" ? "Music generation is not available on macOS." : undefined,
    });
  }

  if (os !== "darwin") {
    list.push({
      id: "nvidia-driver",
      name: "NVIDIA driver",
      level: "optional",
      enables: "faster AI models on an NVIDIA graphics card. Not needed for AMD or Intel graphics (Vulkan drivers come with the system).",
      terms: "Free.",
      needsAdmin: true,
      install: os === "win32" ? ["start https://www.nvidia.com/Download/index.aspx"] : ["sudo ubuntu-drivers install  # Ubuntu; other distributions: see docs"],
      check: "nvidia-smi -L",
      docs: "https://www.nvidia.com/Download/index.aspx",
    });
  }

  list.push({
    id: "ai-tool",
    name: "Connection to the person's AI tools (MCP)",
    level: "optional",
    enables: "Claude Code, Codex, Cursor, Windsurf, Gemini CLI, VS Code and Claude Desktop can search shared code, use the network and configure BitPull",
    terms: "Free.",
    needsAdmin: false,
    install: ["bitpull connect <claude-code|codex|cursor|windsurf|gemini|vscode|claude-desktop>"],
    check: "bitpull connect --list",
    docs: BITPULL_DOCS,
  });
  return list;
}

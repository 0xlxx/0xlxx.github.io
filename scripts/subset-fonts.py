#!/usr/bin/env python3
"""
按站点实际用到的字符重新生成自托管 Web 字体子集。

这个脚本**不参与构建**，只在内容或样式变化后手动运行：

    uv run --with fonttools --with brotli python scripts/subset-fonts.py

或者：

    python3 -m pip install fonttools brotli
    python3 scripts/subset-fonts.py

输出（都要提交）：

    src/assets/fonts/newsreader-core.woff2
    src/assets/fonts/newsreader-ext.woff2
    src/assets/fonts/jetbrains-mono-core.woff2
    src/assets/fonts/jetbrains-mono-ext.woff2
    src/assets/fonts/subset-manifest.json
    src/styles/fonts.css

什么时候需要重跑：
- 新文章用了字体里还没有的字符（尤其是 Latin-1 / Latin Extended-A 之外的字符）；
- 新增了带重音符号等字符的界面文案；
- 改了字体权重、OpenType 特性或字族。
重跑会把当前内容里用到的字符并入 core 文件，这样这些页面就不用再下载
extended 文件；extended 仍然只在页面真的用到其中字符时才请求。

字体来源固定到 google/fonts 的具体 commit，并校验 SHA-256：
- Newsreader 1.003（opsz 实例化为 16pt，wght 去掉未使用的 200–400，保留 400–800）
- JetBrains Mono 2.211（wght 只保留 400–500；站点实际只用 400）

两个字族的 OFL 版权行都没有 Reserved Font Name，因此保留内部字族名。
如果以后换源，脚本会检查这一点并在需要改名时停下。
"""

from __future__ import annotations

import hashlib
import json
import shutil
import sys
import tempfile
import urllib.request
from pathlib import Path

try:
    from fontTools import subset
    from fontTools.ttLib import TTFont
    from fontTools.ttLib.tables._g_l_y_f import GlyphCoordinates
    from fontTools.varLib.instancer import OverlapMode, instantiateVariableFont
except ImportError:  # pragma: no cover - 手动运行时的友好提示
    sys.exit(
        "缺少 fonttools/brotli。请用下面的命令运行：\n"
        "  uv run --with fonttools --with brotli python scripts/subset-fonts.py"
    )

ROOT = Path(__file__).resolve().parent.parent
FONT_DIR = ROOT / "src" / "assets" / "fonts"
CSS_PATH = ROOT / "src" / "styles" / "fonts.css"
MANIFEST_PATH = FONT_DIR / "subset-manifest.json"
CACHE_DIR = ROOT / ".font-cache"

SOURCES = {
    "newsreader": {
        "family": "Newsreader",
        "cssWeight": "400 500",
        "url": (
            "https://raw.githubusercontent.com/google/fonts/"
            "991ce1de6075188e6b8977a5aa9fcd3610a4e946/"
            "ofl/newsreader/Newsreader%5Bopsz%2Cwght%5D.ttf"
        ),
        "sha256": "8a08d13f8a6c0d51be379a60af84f945f65369a67e509ee3c3bdcc421254d7c1",
        "version": "Version 1.003",
        "cacheName": "Newsreader-1.003.ttf",
        # opsz 固定成 16（源文件默认 18，站点文件一直是 16pt）。
        # wght 只去掉未使用的 200–400；保留 400–800 而不是缩到 400–500：
        # 缩小右端点会重新归一化轴坐标，500 权重的字形会出现 <1 unit 的差异，
        # 在 36px 标题上变成可测的像素差。CSS 仍只声明 400–500，700 依旧走合成粗体。
        "axes": {"opsz": 16, "wght": (400, 800)},
        "features": ["liga", "rvrn", "kern", "mark", "mkmk"],
    },
    "jetbrains-mono": {
        "family": "JetBrains Mono",
        "cssWeight": "400 500",
        "url": (
            "https://raw.githubusercontent.com/google/fonts/"
            "2e05c1cf00a6e4f40a4b931600a90881c26e15cd/"
            "ofl/jetbrainsmono/JetBrainsMono%5Bwght%5D.ttf"
        ),
        "sha256": "48715a42ec242c21e9f02692891e147d022299a52e48d5e413e1a942193ffeda",
        "version": "Version 2.211",
        "cacheName": "JetBrainsMono-2.211.ttf",
        # 站点只用 400，但保留成 variable（400–500）而不是固定静态实例：
        # 静态实例会改变 Chromium 的亚像素步进，13px 的日期/代码会出现可测的相位差。
        "axes": {"wght": (400, 500)},
        "features": ["calt", "ccmp", "mark"],
    },
}

# 站点真正会读的文本来源。这里读的是“可能被渲染”的字符串，不读构建产物。
TEXT_GLOBS = ("content/posts/*.md", "content/posts/*.mdx", "src/**/*.ts", "src/**/*.tsx", "src/**/*.css")
TEXT_FILES = ("index.html",)

ASCII = set(range(0x20, 0x7F))
# 每个页面几乎都会用到的标点：弯引号、长短破折号、省略号、列表圆点、NBSP。
ALWAYS_CORE = {
    0x00A0,
    0x2013,
    0x2014,
    0x2018,
    0x2019,
    0x201A,
    0x201C,
    0x201D,
    0x201E,
    0x2022,
    0x2026,
}
LATIN1 = set(range(0x00A0, 0x0100))
LATIN_EXT_A = set(range(0x0100, 0x0180))
# 组合重音：输入法/复制粘贴可能给出 NFD 形式的 é（e + U+0301）。
COMBINING = set(range(0x0300, 0x0305)) | {0x0308, 0x0309, 0x0323}
# 原 Google Fonts latin 子集里已有的少量通用标点/符号；避免把它们从字体里删掉。
LEGACY_EXTRA = {
    0x02BC,
    0x02C6,
    0x02DA,
    0x02DC,
    0x2032,
    0x2033,
    0x2039,
    0x203A,
    0x2044,
    0x20AC,
    0x2122,
    0x2191,
    0x2193,
    0x2212,
    0x2215,
}

COVERAGE = ASCII | LATIN1 | LATIN_EXT_A | COMBINING | LEGACY_EXTRA
NAME_IDS = [0, 1, 2, 3, 4, 5, 6, 13, 14]


def sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1 << 20), b""):
            digest.update(chunk)
    return digest.hexdigest()


def source_path(key: str, config: dict) -> Path:
    """下载并校验固定版本的源字体，缓存到 .font-cache/（已 gitignore）。"""
    CACHE_DIR.mkdir(exist_ok=True)
    target = CACHE_DIR / config["cacheName"]
    if target.exists() and sha256(target) == config["sha256"]:
        return target
    print(f"download {config['family']} …")
    temp = target.with_suffix(".download")
    try:
        with urllib.request.urlopen(config["url"], timeout=120) as response:
            temp.write_bytes(response.read())
    except Exception as error:  # pragma: no cover - 网络问题
        temp.unlink(missing_ok=True)
        sys.exit(
            f"下载 {config['family']} 失败：{error}\n"
            f"可以手动下载 {config['url']} 并放到 {target}"
        )
    actual = sha256(temp)
    if actual != config["sha256"]:
        temp.unlink(missing_ok=True)
        sys.exit(
            f"{config['family']} 源文件校验失败：\n"
            f"  期望 {config['sha256']}\n  实际 {actual}"
        )
    temp.replace(target)
    return target


def read_used_codepoints() -> set[int]:
    used: set[int] = set()
    paths: list[Path] = []
    for pattern in TEXT_GLOBS:
        paths.extend(ROOT.glob(pattern))
    paths.extend(ROOT / name for name in TEXT_FILES)
    for path in paths:
        if path.is_file():
            used.update(ord(char) for char in path.read_text(encoding="utf-8"))
    return used


def round_glyphs(font: TTFont) -> None:
    """和 Google Fonts 的实例化结果对齐：坐标取整，否则 400 权重会出现 <1 unit 的偏差。"""
    glyf = font["glyf"]
    for name in font.getGlyphOrder():
        glyph = glyf[name]
        if glyph.numberOfContours > 0:
            glyph.coordinates = GlyphCoordinates(glyph.coordinates)
            glyph.coordinates.toInt()
            glyph.recalcBounds(glyf)
            font["hmtx"][name] = (font["hmtx"][name][0], glyph.xMin)
        elif glyph.numberOfContours < 0:
            for component in glyph.components:
                component.x = int(round(component.x))
                component.y = int(round(component.y))
            glyph.recalcBounds(glyf)
            font["hmtx"][name] = (font["hmtx"][name][0], glyph.xMin)
    for name, (advance, _) in list(font["hmtx"].metrics.items()):
        font["hmtx"].metrics[name] = (int(round(advance)), font["hmtx"][name][1])


def prepare(config: dict, path: Path) -> TTFont:
    font = TTFont(path)
    font = instantiateVariableFont(
        font,
        config["axes"],
        inplace=False,
        optimize=True,
        # 默认的 KEEP_AND_SET_FLAGS 会给大量字形补 OVERLAP_SIMPLE 位，
        # Chrome 在小字号下会因此改变栅格化结果（实测 16px 字形变细）。
        overlap=OverlapMode.KEEP_AND_DONT_SET_FLAGS,
    )
    round_glyphs(font)
    if "gvar" in font:
        # instancer 会省略空 variation；fontTools 的 subsetter 期望每个保留字形都有条目。
        variations = font["gvar"].variations
        for name in font.getGlyphOrder():
            variations.setdefault(name, [])
    return font


def has_hinting(font: TTFont) -> bool:
    if any(tag in font for tag in ("fpgm", "prep", "cvt ")):
        return True
    if "glyf" in font:
        for glyph in font["glyf"].glyphs.values():
            program = getattr(glyph, "program", None)
            if program is not None and program.getAssembly():
                return True
    return False


def subset_font(source: TTFont, codepoints: set[int], config: dict) -> TTFont:
    options = subset.Options()
    options.layout_features = config["features"]
    options.name_IDs = NAME_IDS
    options.name_languages = ["*"]
    options.hinting = False
    options.notdef_outline = True
    options.recommended_glyphs = True
    # 必须保留 glyph names（post 格式 2）。改成格式 3 后，Chrome/macOS 在
    # 小字号下会换一套栅格化参数，16px 的字会明显变细——实测像素差可达 255。
    options.glyph_names = True
    options.recalc_bounds = True
    options.recalc_timestamp = False
    options.prune_unicode_ranges = True
    options.drop_tables += ["STAT"]
    subsetter = subset.Subsetter(options=options)
    subsetter.populate(unicodes=sorted(codepoints))
    subsetter.subset(source)
    if has_hinting(source):
        raise SystemExit("subset 后仍然存在 hinting")
    return source


def format_ranges(codepoints: set[int]) -> str:
    values = sorted(codepoints)
    ranges: list[tuple[int, int]] = []
    start = previous = values[0]
    for value in values[1:]:
        if value == previous + 1:
            previous = value
        else:
            ranges.append((start, previous))
            start = previous = value
    ranges.append((start, previous))
    return ", ".join(
        f"U+{start:04X}" if start == end else f"U+{start:04X}-{end:04X}"
        for start, end in ranges
    )


def check_reserved_font_name(font: TTFont, config: dict) -> None:
    copyright_line = font["name"].getDebugName(0) or ""
    if "Reserved Font Name" in copyright_line:
        raise SystemExit(
            f"{config['family']} 的 OFL 声明了 Reserved Font Name；"
            "子集必须同时改内部字族名并同步 CSS，请先处理这一点。"
        )


def build_fonts(used: set[int], output_dir: Path) -> dict:
    font_dir = output_dir / "fonts"
    font_dir.mkdir(parents=True, exist_ok=True)
    manifest: dict = {"sources": {}, "fonts": {}}
    generated: list[tuple[Path, Path]] = []

    for key, config in SOURCES.items():
        path = source_path(key, config)
        original = TTFont(path)
        check_reserved_font_name(original, config)
        if original["name"].getDebugName(5) != config["version"]:
            raise SystemExit(
                f"{config['family']} 版本不符：{original['name'].getDebugName(5)!r} != {config['version']!r}"
            )
        manifest["sources"][key] = {
            "family": config["family"],
            "version": config["version"],
            "url": config["url"],
            "sha256": config["sha256"],
        }

        prepared = prepare(config, path)
        cmap = set(prepared.getBestCmap())
        core = (ASCII | ALWAYS_CORE | (used & COVERAGE)) & cmap
        extended = (COVERAGE - core) & cmap

        entry: dict = {"family": config["family"], "cssWeight": config["cssWeight"], "files": {}}
        for kind, codepoints in (("core", core), ("extended", extended)):
            font = subset_font(prepare(config, path), codepoints, config)
            filename = f"{key}-{kind}.woff2"
            target = font_dir / filename
            font.flavor = "woff2"
            font.recalcTimestamp = False
            font.save(target)
            generated.append((target, FONT_DIR / filename))

            check = TTFont(target)
            actual = set(check.getBestCmap())
            if actual != codepoints:
                raise SystemExit(f"{filename} cmap 与预期不符")
            if has_hinting(check):
                raise SystemExit(f"{filename} 仍带 hinting")

            entry["files"][kind] = {
                "file": filename,
                "bytes": target.stat().st_size,
                "codepoints": sorted(codepoints),
                "unicodeRange": format_ranges(codepoints),
            }
            print(
                f"{filename:28} {target.stat().st_size:>6} B  "
                f"{len(codepoints):>3} codepoints  {check['maxp'].numGlyphs:>3} glyphs"
            )
        manifest["fonts"][key] = entry

    return {"manifest": manifest, "generated": generated, "font_dir": font_dir}


def render_css(manifest: dict) -> str:
    lines = [
        "/*",
        " * 由 scripts/subset-fonts.py 生成，不要手改。",
        " *",
        " * 每个字族拆成两个文件：core 被 index.html preload；extended 只在页面真的",
        " * 用到其中字符时才会请求（unicode-range 只列文件里真实存在的字符）。",
        " * 重新生成：uv run --with fonttools --with brotli python scripts/subset-fonts.py",
        " */",
        "",
    ]
    for entry in manifest["fonts"].values():
        for kind in ("core", "extended"):
            item = entry["files"][kind]
            lines.extend(
                [
                    "@font-face {",
                    f"  font-family: '{entry['family']}';",
                    "  font-style: normal;",
                    f"  font-weight: {entry['cssWeight']};",
                    "  font-display: optional;",
                    f"  src: url('../assets/fonts/{item['file']}') format('woff2');",
                    f"  unicode-range: {item['unicodeRange']};",
                    "}",
                    "",
                ]
            )
    return "\n".join(lines)


def write_outputs(build: dict) -> None:
    manifest = build["manifest"]
    for temp, target in build["generated"]:
        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(temp, target)
    CSS_PATH.write_text(render_css(manifest), encoding="utf-8")
    MANIFEST_PATH.write_text(
        json.dumps(manifest, ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
    )


def check_outputs(build: dict) -> int:
    manifest = build["manifest"]
    expected_css = render_css(manifest).encode("utf-8")
    expected_manifest = (json.dumps(manifest, ensure_ascii=False, indent=2) + "\n").encode("utf-8")
    problems = []
    if CSS_PATH.read_bytes() != expected_css:
        problems.append(str(CSS_PATH.relative_to(ROOT)))
    if MANIFEST_PATH.read_bytes() != expected_manifest:
        problems.append(str(MANIFEST_PATH.relative_to(ROOT)))
    for temp, target in build["generated"]:
        if not target.exists() or target.read_bytes() != temp.read_bytes():
            problems.append(str(target.relative_to(ROOT)))
    if problems:
        print("以下文件与重新生成的结果不一致：")
        for problem in problems:
            print(f"  {problem}")
        return 1
    print("检查通过：字体、CSS 和 manifest 都是最新的。")
    return 0


def main() -> int:
    check_only = "--check" in sys.argv[1:]
    used = read_used_codepoints()
    with tempfile.TemporaryDirectory() as temp:
        build = build_fonts(used, Path(temp))
        if check_only:
            return check_outputs(build)
        write_outputs(build)

    print()
    print(f"core 总大小：{(FONT_DIR / 'newsreader-core.woff2').stat().st_size + (FONT_DIR / 'jetbrains-mono-core.woff2').stat().st_size} B")
    print("已写入 src/assets/fonts/ 与 src/styles/fonts.css。")
    print("内容新增字符后记得重跑本脚本；否则新字符会落到 extended 文件。")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

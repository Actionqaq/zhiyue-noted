# 知页图标

`zhiyue-source.png` 为使用 OpenAI 内置图片生成工具制作的原始图标。森林绿、叠放纸页与连接符号对应本项目的笔记与知识关系功能；不是从其他软件中提取的图标。

在仓库根目录执行 `./desktop/export-icon.ps1`，将原图等比转换为包含 16、24、32、48、64、128、256 像素图层的 `zhiyue.ico`，以及页面使用的 256 像素 `www/zhiyue-icon.png`。转换保留透明边角，不改变设计。

EXE 通过 `ApplicationIcon` 使用 ICO，窗口通过嵌入资源加载同一图标；页面顶部与 favicon 使用 PNG。图标已经随发布包内置，用户无须运行转换脚本。

生成提示词（透明背景开启）：

> Create one finished Windows desktop application icon for an offline note-taking and knowledge-connection app called Zhiyue (知页). This is the actual production icon, not a mockup, not an icon sheet. Square canvas, transparent outside a large centered softly rounded-square tile, the tile fills about 88% of the canvas, no drop shadow outside the tile. Sophisticated restrained forest green tile (#24583D), very subtle lighter jade variation, almost flat vector-like visual style. Center a bold, beautifully balanced warm ivory paper/page symbol: two simple overlapping upright page shapes, the front page has one small folded upper-right corner, with a single clean branching/link motif of three rounded connected points subtly integrated inside the page in forest green. A small muted sage rear-page accent conveys a second linked note. Generous clean shapes, crisp thick silhouettes, high contrast, optically centered, harmonious geometry. The symbol must read clearly at 32x32 and 16x16, so use very few shapes and avoid thin strokes, fine details, small text. Quiet, polished, inviting professional productivity software aesthetic. No letters or words or Chinese glyphs, no watermark, no border frame around the canvas, no surrounding objects, no photo, no perspective, no 3D extrusion, no floating detached particles. A single memorable paper-and-connection emblem on its forest-green rounded tile with genuine transparent corners.

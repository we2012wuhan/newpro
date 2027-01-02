# 自托管前端库（static/vendor）

电子书阅读器 `/books` 用到的第三方库，直接提交到仓库，不做构建、不走 CDN。
书架首屏不加载这些文件：打开 PDF 时才注入 pdf.js，打开 EPUB 时才依次注入 JSZip 和 epub.js。

| 目录 | 库 | 版本 | 来源 | 许可证 |
| --- | --- | --- | --- | --- |
| `pdfjs/` | pdf.js（pdfjs-dist，经典 UMD 构建） | 3.11.174 | https://registry.npmjs.org/pdfjs-dist/-/pdfjs-dist-3.11.174.tgz | Apache-2.0（见 `pdfjs/LICENSE`） |
| `jszip/` | JSZip | 3.10.1 | https://registry.npmjs.org/jszip/-/jszip-3.10.1.tgz | MIT / GPLv3（见 `jszip/LICENSE.markdown`） |
| `epubjs/` | epub.js（EPUB 渲染，依赖全局 JSZip） | 0.3.93 | https://registry.npmjs.org/epubjs/-/epubjs-0.3.93.tgz | BSD-2-Clause（见 `epubjs/LICENSE`） |

## 文件与校验值（SHA-256）

```text
5b5799e6f8c680663207ac5b42ee14eed2a406fa7af48f50c154f0c0b1566946  pdfjs/pdf.min.js
feabdf309770ed24bba31a5467836cdc8cf639c705af27d52b585b041bb8527b  pdfjs/pdf.worker.min.js
06eae15745107b4aa508c95538275251f69bfb9f1175621fc458d9f42ed082d4  epubjs/epub.min.js
acc7e41455a80765b5fd9c7ee1b8078a6d160bbbca455aeae854de65c947d59e  jszip/jszip.min.js
```

- `pdfjs/cmaps/`（169 个 `.bcmap`，约 1.1 MB）和 `pdfjs/standard_fonts/`（16 个字体文件，约 0.8 MB）
  原样来自 pdfjs-dist，中文 PDF 的 CMap 与标准字体回退需要它们。
- 没有提交 source map；`.min.js` 末尾的 `sourceMappingURL` 注释只在打开开发者工具时才会被请求，不影响页面。
- 升级步骤：下载对应 npm tarball，覆盖同名文件，重新核对上表 SHA-256，并跑一遍 `tests.test_books`。

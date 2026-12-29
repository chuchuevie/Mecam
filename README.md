# Mecam · 手势贴纸相机

用摄像头和双手玩的表情包相机：左手弹声音，右手抓贴纸、扔、拍、调大小，张嘴大笑时贴纸从嘴里喷出来。
内置原创角色「小奶盒」，也可以换成你自己的表情包。
全部在你自己的浏览器里运行，摄像头画面不上传。

*A hand-gesture meme camera that runs entirely in your browser. English below.*

---

## 怎么玩（下载包，推荐）

1. 打开本项目的 **Releases** 页面，下载最新的 `Mecam-v….zip`，解压。
2. 双击启动：
   - **Mac**：`启动 Mecam（Mac）.command`（第一次如果提示「无法验证开发者」：右键 → 打开 → 打开）
   - **Windows**：`启动 Mecam（Windows）.bat`（如果出现「Windows 已保护你的电脑」：更多信息 → 仍要运行）
3. 浏览器会打开 `http://127.0.0.1:5175/`，允许摄像头，把双手放进画面。推荐 Chrome / Edge。

需要电脑上装有 [Node.js](https://nodejs.org)（国内镜像：<https://npmmirror.com/mirrors/node/>）。Mac 上已有 python3 也可以。

也可以直接打开网页版（GitHub Pages，见仓库右侧 About 里的链接），同样只在你本地运行。

## 手势

随便玩，想怎么玩就怎么玩。左手管声音，右手管贴纸。

| 手势 | 效果 |
|---|---|
| 左手当钢琴：拇指收、食指、中指、无名指+小指往下按 | 声音 1–4 |
| 任意一只手握拳 | 喵 + 「比耶吐舌」弹出来 |
| 张嘴大笑（只微笑不算） | 笑声一直循环，大笑的贴纸从嘴里源源不断喷出来 |
| 左手比八字按住 | 长笑，贴纸绕着你的脸转圈 |
| 右手张开、手心对镜头停一下 | 选中的贴纸飞到手心跟着走，离镜头近就变大 |
| 右手捏住贴纸 | 拖动，松手甩出去 |
| 捏住贴纸往镜头推 / 往后拉 | 放大 / 缩小；手停 3 秒或松手就定住 |
| 右手张开扫过贴纸 | 拍飞 |
| 右手握拳再一下张开 | 所有贴纸随机打散 |

还藏着彩蛋，你能找到吗？

画面上方会显示识别到了哪只手、笑的程度和刚刚触发的声音。点右上角「怎么玩」看完整说明。

## 做你自己的贴纸和声音

- **上传图片**：贴纸栏 →「我的贴纸」→ 添加图片（或者直接把图片拖进画面）。白底会自动抠掉，还可以用橡皮擦修。
- **换声音**：把音频文件拖到右边的声音格子上。
- **会一直保存**：这些都存在你自己电脑的浏览器里，下次打开还在。换浏览器或清除浏览器数据会看不到，记得先导出。
- **删内置贴纸**：鼠标移到内置贴纸上点 ✕，贴纸栏里随时能恢复。
- **分享**：「我的贴纸」→「导出贴纸包」得到一个 `.zip`，别人「导入贴纸包」就能用（也可以直接把 zip 拖进画面）。
- **整套换皮肤**：贴纸包里名叫「捧腹大笑」「抱头大笑」「仰头大笑」「指你大笑」的贴纸，会代替内置角色在大笑时喷出来；「比耶吐舌」会在握拳时弹出来。

## 隐私

- 手和脸的识别用的是 Google MediaPipe 模型，模型文件就在本项目里，在你的电脑上运行。
- 页面只允许加载本站自己的文件（Content-Security-Policy），画面、手部和脸部数据都不会上传。MediaPipe 自带的 Google 使用统计请求也会被这条规则拦下。
- 导出贴纸包时，擦掉的部分会真正从图片里去掉，静态图片的拍摄地点等信息也不会带上。

## 素材与版权

- **代码**：MIT 协议（见 [LICENSE](LICENSE)）。
- **内置贴纸和声音**：本项目原创（由 `art/make_pack.py` 生成），同样是 MIT。
- **你导入的素材**：只存在你自己的浏览器里。公开分享贴纸包前，请确认你有权使用里面的图片和声音。
- **模型**：MediaPipe 模型为 Apache-2.0，见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。

## 开发

```bash
npm install
npm run dev        # 开发服务器 http://127.0.0.1:5174/
npm test           # 单元测试
python3 scripts/player_smoke.py  # 玩家界面的浏览器检查（先 npm run release）
npm run build      # 生成 dist/
npm run release    # 生成玩家下载包 release/out/Mecam-v….zip
```

技术栈：Vite + TypeScript（无框架）、`@mediapipe/tasks-vision`（HandLandmarker + FaceLandmarker）。
手势识别和路由在 `src/core/`（纯逻辑，有测试），界面和渲染在 `src/app/`。
开发者面板：`npm run dev` 后在网址后面加 `?lab`，或点右上角「开发者工具」（网页版和下载包不含这个面板）。
结构说明见 [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)。

---

## English

**Mecam** is a camera toy: the left hand plays sounds like a finger piano, the right hand grabs, throws, slaps and resizes stickers, and an open-mouth laugh makes laughing stickers burst out of your mouth. Everything runs locally in the browser (MediaPipe models shipped with the app; the page's CSP blocks connections to other sites).

- **Play**: download `Mecam-v….zip` from Releases, unzip, double-click `启动 Mecam（Mac）.command` or `启动 Mecam（Windows）.bat` (needs Node.js), or open the GitHub Pages link.
- **Your own stickers and sounds** are kept in your browser; export / import them as a pack `.zip`.
- **License**: MIT, including the built-in stickers and sounds, which are original to this project. Third-party parts: [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
- **Develop**: `npm install`, `npm run dev`, `npm test`, `npm run release`.

# Back Alley

雨夜后巷里的浏览器 FPS。单场景，打靶、打酒瓶，没有关卡和剧情，主要是把雨、湿地反射、体积光和枪械动画堆在一起。

## 操作

- `WASD` 移动，`Shift` 冲刺，`Space` 跳跃，`C` 蹲下
- 鼠标左键射击，右键瞄准，`R` 换弹
- `Esc` 释放鼠标
- 右下角可以调画质和灵敏度

## 运行

需要 Node.js 18+。

```bash
npm install
npm run dev
```

打开 http://127.0.0.1:5173。

构建：

```bash
npm run build
npm run preview
```

`public/assets` 里已经带了运行所需的贴图、模型和 HDRI，不用再下载。要重新拉取素材：

```bash
npm run assets
```

## 技术

- Three.js r187：渲染
- Rapier 3D：角色和场景碰撞
- postprocessing + N8AO：Bloom、SMAA、环境光遮蔽
- Vite 8：开发与构建
- 声音用 Web Audio 实时合成，没有音频文件

## 素材

场景里的模型、贴图和 HDRI 来自 [Poly Haven](https://polyhaven.com/)，CC0。代码 MIT。

需要支持 WebGL2 的浏览器，建议用最新的 Chrome 或 Edge。

# r2-image-worker

一个基于 Cloudflare Worker + R2 的轻量图片转换服务。

这个项目的目标很明确：

- 从 R2 读取原图
- 支持通过 `w` / `h` 调整尺寸
- 支持通过 `q` 调整压缩质量
- 通过 `caches.default` 做边缘缓存
- 把生成后的 JPEG 变体重新写回 R2

它不依赖 Cloudflare Images，也不依赖 Cloudflare Containers。

## 功能说明

- 纯 Worker 运行时实现
- 原图存储在 R2
- 支持 URL 编码路径，包含中文文件名
- 支持源格式：
  - PNG
  - JPEG / JPG
- 只要请求里带 `q`，默认输出 `image/jpeg`
- 转换结果会缓存到边缘节点
- 转换结果会持久化到 R2 的 `__variants__/...` 路径下
- 非图片文件或超过阈值的大文件会直接回原文件

## 查询参数

- `w`：目标宽度，最大 `4096`
- `h`：目标高度，最大 `4096`
- `q`：质量等级，范围 `1-10`

质量映射规则：

- `q=1` -> JPEG 质量 `10`
- `q=10` -> JPEG 质量 `100`
- 未传 `q` 但发生了转换 -> 默认 JPEG 质量 `95`

如果 `w` 和 `h` 都没传：

- 没有 `q`：直接返回原文件
- 带了 `q`：只做 JPEG 转码，不改尺寸

## 工作流程

正常请求处理流程：

1. 根据 URL 路径定位 R2 对象
2. 如果没有任何转换参数，直接返回原文件
3. 如果 R2 里已经有变体文件，直接返回变体
4. 否则在 Worker 里解码原图
5. 按 `w` / `h` 做缩放
6. 编码成 JPEG
7. 将变体写回 R2
8. 将响应写入边缘缓存

## 返回行为

原文件直返的情况：

- 没有传 `q` / `w` / `h`
- 源文件不是 PNG/JPEG
- 源文件大于 `20 MB`
- 图片处理过程中出现异常

转换后的返回：

- `Content-Type` 一定是 `image/jpeg`
- URL 后缀仍然可能是原始文件名，比如 `.png`

这是当前设计下的有意行为。客户端应该以响应头里的 `Content-Type` 为准，而不是只看 URL 后缀。

## 调试响应头

为了方便排查，Worker 会返回一些额外响应头：

- `X-Image-Engine: source-original`
  - 没有转换参数，直接返回原文件
- `X-Image-Engine: source-bypass`
  - 因为文件类型或文件大小不满足条件，直接跳过处理
- `X-Image-Engine: worker-js`
  - 本次请求在 Worker 中完成了转换
- `X-Image-Engine: r2-variant`
  - 本次请求直接命中了 R2 中已有的变体
- `X-Image-Engine: fallback-original`
  - 图片处理失败，降级返回原文件
- `X-Image-Quality`
  - 本次 JPEG 编码实际使用的质量值
- `X-Image-Variant-Key`
  - 本次使用或生成的 R2 变体 key
- `X-Image-Skip-Reason`
  - `source-too-large`
  - `unsupported-image-type`
  - `unsupported-source-type`

## 保护策略

为了控制 CPU 开销，以下几类请求不会进入图片处理链路：

- 源文件大于 `20 MB`
- 源文件不是图片
- 源文件是图片，但不是当前支持转换的 PNG/JPEG

这类请求即使带了 `q`、`w`、`h`，也会直接返回原文件。

## 已知限制

- 目前只支持 PNG/JPEG 进入转换链路
- 其他图片类型如 WebP、GIF、BMP、AVIF、SVG、ICO、TIFF 会被识别为图片，但会直接回原文件
- 首次处理大图时仍然可能消耗较多 Worker CPU
- 透明 PNG 会先铺白底，再编码成 JPEG
- 只要带 `q`，当前默认就是 JPEG 输出语义
- R2 中的 `__variants__/...` 变体会持续累积，后续可以再补清理策略

## 示例

原图直返：

```txt
/banner.png
```

只做 JPEG 压缩：

```txt
/banner.png?q=7
```

按宽度等比缩放：

```txt
/banner.png?w=1200&q=8
```

指定宽高缩放：

```txt
/banner.png?w=1200&h=630&q=6
```

中文文件名：

```txt
/%E6%8A%93%E5%B0%8F%E7%8C%AAPSD-banner-3.png?q=8
```

## 安装与部署

安装依赖：

```bash
npm install
```

检查 [wrangler.toml](/Users/lqj/code/mj-cn/r2-image-worker/wrangler.toml) 中的 R2 绑定：

```toml
[[r2_buckets]]
binding = "MY_BUCKET"
bucket_name = "mjapi-r2"
```

部署：

```bash
npm run deploy
```

查看实时日志：

```bash
npm run tail
```

## 项目结构

- [src/index.js](/Users/lqj/code/mj-cn/r2-image-worker/src/index.js)：Worker 主逻辑
- [wrangler.toml](/Users/lqj/code/mj-cn/r2-image-worker/wrangler.toml)：Worker 与 R2 绑定配置
- [package.json](/Users/lqj/code/mj-cn/r2-image-worker/package.json)：依赖与脚本


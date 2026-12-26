# 识图 API 批量准确率评测使用说明

本目录用于横向对比不同视觉大模型（智谱、魔搭、百炼、Gemini 等）对同一批支付截图的**识别准确率与响应耗时**。

> 隐私保护：`providers.json`、`cases.json`、`images/` 和 `report-*.md` 均已加入 `.gitignore`，不会被提交到 Git。

## 三步开始评测

### 1. 配置你要对比的 API Key
```bash
cp ocr-eval/providers.example.json ocr-eval/providers.json
```
编辑 `ocr-eval/providers.json`，把要测的平台 `enabled` 设为 `true` 并填入真实 `apiKey`。

### 2. 放入测试截图
把 3~15 张典型账单截图放到 `ocr-eval/images/` 目录下（支持 `.jpg` / `.jpeg` / `.png` / `.webp`）。

- **快速预览模式（零配置）**：直接跳过 `cases.json`，脚本会自动扫描 `ocr-eval/images/` 下全部图片并横向输出每家 API 的识别结果与耗时。
- **自动打分模式（推荐）**：复制 `cases.example.json` 为 `ocr-eval/cases.json`，填上每张图的标准答案（`expected` 中每个字段都可选，只填你关心的字段即可；`date` 填 `"TODAY"` 表示期望默认落到当天）。

### 3. 运行评测
```bash
# 对比所有已启用的服务商
npm run eval:ocr

# 只测单个服务商（按 providers.json 里的 id）
node scripts/eval-ocr-apis.mjs --provider zhipu
```

运行完成后，终端会打印汇总得分表，并在 `ocr-eval/report-YYYYMMDD-HHmm.md` 生成包含错题差异和模型原始输出的详细报告。

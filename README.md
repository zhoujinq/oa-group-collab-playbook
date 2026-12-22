# OA Group Collab Playbook（OA 群协作 AI Native 最佳实践）

当前版本：**v0.1.0**

> **核心判断**：OA 工作群不是办公室，而是高噪音的异步消息总线。没有协议的群聊只会把每个人的注意力榨干；在无协议的群里直接拉进 AI Agent，只会把垃圾信息放大 10 倍。

一套面向 **飞书 / 钉钉 / 企业微信 / Slack** 的硬核群协作协议，同时覆盖 **「人 + 人」** 与 **「人 + 多 Agent」** 混合群。拒绝“多沟通、保持对齐”之类的正确废话，只保留**不可替换的公理、可量化的硬门禁、拿来就能复制的卡片模板**，以及一个**零依赖离线交互工作台**。

---

## 5 条核心公理

1. **单主责人公理（One Owner, Zero "We"）**
   任何群、任何议题、任何 Action Item 都只能有 **1 个 DRI（Directly Responsible Individual）**。写“大家看一下”或“@所有人跟进”等价于没人负责。
2. **结论与过程分离公理（Thread ≠ Ledger）**
   聊天记录是易逝的草稿纸，不是事实源（SSOT）。同一议题群内来回超过 **15 条消息**仍未收敛，必须立刻熔断，转文档或 10 分钟语音，并将拍板结果以**结论沉淀卡**回贴置顶。
3. **交接卡替代口头接力公理（Contract Over Chat）**
   人交给人、人交给 Agent、Agent 交给 Agent，一律禁止“帮我跟一下”。合法交接必须包含 **SSOT 链接 + 完成定义（DoD）+ 截止时间 + 验收人**，缺一项接收方有权直接打回。
4. **人机混合群默认静默公理（Silent by Default）**
   AI Agent 在群里默认**只读不发言**，仅在被显式触发（`@Bot` / 指定命令 / 路由规则）时由**唯一主责 Bot**响应。严禁 Bot 在公屏互相触发形成复读死循环；任何红区（外部发送、删除、扣费、改生产）动作必须由人类 DRI 显式批准。
5. **异步优先与到期自毁公理（Async First, TTL Always）**
   非 P0 故障禁止 `@所有人` 与无上下文的“在吗”；“收到”一律改用 Emoji 回应。所有临时项目群建群即写明到期日（`TTL ≤ 14 天`），到期产卡归档解散，绝不留僵尸群。

---

## 30 秒上手

### 方式 1：打开离线交互工作台（推荐）
- **在线访问**：[GitHub Pages 工作台](https://zhoujinq.github.io/oa-group-collab-playbook/)
- **本地离线使用**：直接双击打开仓库根目录的 `index.html`（零外部 CDN、零构建步骤、支持桌面与移动端）。
  - **模块 A（10 秒健康度诊断器）**：勾选当前群症状 → 算出失控等级、锁定**最致命的 1 个根因**、给出立刻执行的 **3 条止血动作**。
  - **模块 B（标准化卡片生成器）**：填写项目名、单主责人、目标、DDL 与是否含 AI Agent → 实时生成适配飞书/钉钉/企微/Slack 的 Markdown 卡片，支持一键复制与导出 `.md`。

### 方式 2：直接复制方法论与模板
- `playbook/01-axioms-and-antipatterns.md`：6 个高频失控模式与对应硬门禁。
- `playbook/02-templates.md`：4 张标准卡片（建群公约卡 / 交接卡 / 结论沉淀卡 / 升级止损卡）。
- `playbook/03-human-agent-group-protocol.md`：人 + 多 Agent 混合群的触发矩阵、防复读门禁与红黄绿权限边界。

### 方式 3：把 `SKILL.md` 挂给你的 AI Agent
将根目录的 `SKILL.md` 加载到你的 AI 助手或群机器人中。之后只要把杂乱群聊丢给它，它会强制按「先诊断根因 → 再套硬门禁 → 输出可复制卡片」的流程交付，而不会吐出一堆四平八稳的通用建议。

---

## 仓库结构

```text
oa-group-collab-playbook/
├── README.md                                # 一页讲清痛点、5 条公理与使用方式
├── SKILL.md                                 # 跨 Agent 可复用的群治理 Skill
├── index.html                               # 离线可用的暖纸风单页交互工作台（零外部依赖）
├── playbook/
│   ├── 01-axioms-and-antipatterns.md        # 6 个高频失控模式与量化硬门禁
│   ├── 02-templates.md                      # 4 张可直接复制的标准化 Markdown 卡片
│   └── 03-human-agent-group-protocol.md     # 人 + 多 Agent 混合群协作协议
└── tests/
    ├── test-suite.mjs                       # 单元测试（诊断引擎、模板生成、XSS/边界、文档结构）
    └── headless-e2e.mjs                     # 无头 Chrome E2E 巡检（0 报错、0 外部请求、交互实测）
```

---

## 本地测试与验收

需要 Node.js 20+（无头巡检需本机安装 Chrome/Chromium）：

```bash
# 1. 运行核心逻辑、XSS 边界与文档结构测试
node --test tests/test-suite.mjs

# 2. 运行无头 Chrome 全功能与零外部请求巡检
node tests/headless-e2e.mjs
```

## License

MIT

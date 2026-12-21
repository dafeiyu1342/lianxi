# Third-party notices / 第三方声明

本项目的设计与部分机制来自下列开源项目。**它们各自的版权声明与许可条款随本文件一并保留；分发本项目时必须保留本文件。**
This project's design and several mechanisms derive from the open-source projects below. Their copyright notices and license terms are retained here and must be kept in all copies and substantial portions of this software.

| 上游项目 | 作者 | 许可 | 本项目里用到的部分 | 用到的方式 |
|---|---|---|---|---|
| [虚穹枢 xuqiongshu](https://github.com/mooxy3/xuqiongshu) | 源墨衍 | MIT | 记忆精神网（神经元/隧道/脑区/巩固搬家）、情绪与神经化学、心境/压抑/反刍、在乎/习惯化、自我模型、身体时钟与困意、欲望、睡眠回放/定型/REM、突触标记与捕获、浮现/竞争抑制/情境、提取即再巩固/复述/重评 | **按其源码逐段对照重写**：原版是 CommonJS，这里是 ESM 重写；常量逐个核对过；少量较长的行与原版相同（多为常量表和通用循环） |
| [灵枢 lingshu / dsh-memory](https://github.com/FuRongJun-1999/dsh-memory) | FuRongJun-1999 | MIT | 治理型记忆：写闸分层、审批裁决、审计链、遗忘四态、自我层、演化账本、CCG 六要素 | 设计与数据结构对齐，自行实现（存储改用 SQLite） |
| DeepSeek Harness | DeepSeek | — | 运行宿主（面板是它的插件包） | 仅作为运行环境，**未包含其代码** |

## 上游许可证原文

### 虚穹枢 xuqiongshu

```
MIT License

Copyright (c) 2026 源墨衍

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

### 灵枢 lingshu / dsh-memory

```
MIT License

Copyright (c) 2026 FuRongJun-1999

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## 说明

- 上游许可证允许再授权，本项目在保留上述声明的前提下对**自己的部分**附加了非商业限制（见 `LICENSE`）。**这个限制不适用于、也不能改变上游项目自身的许可。**
- 如果你是上游作者，认为这里的署名或描述不准确，请开 issue，会尽快更正。

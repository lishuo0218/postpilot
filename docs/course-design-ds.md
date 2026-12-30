# PostPilot 数据结构课程设计说明（作业四）

本分支 `feat/course-design-ds` 在不改动数据库表结构、不引入新第三方依赖的前提下，于 `apps/server/src/utils/ds/` 中实现并接入了作业四要求的全部必做数据结构与可选加分结构，均直接服务于 PostPilot 的真实业务链路。

## 1. 数据结构与业务接入对照表

| 类别 | 结构 / 算法 | 核心源码 | 接入业务位置 | 时间 / 空间复杂度 | 业务作用 |
| --- | --- | --- | --- | --- | --- |
| **链表（必做）** | 双向链表（哨兵节点）+ 哈希表 `LRUCache` | `apps/server/src/utils/ds/lruCache.js` | `apps/server/src/routes/inbox.js` | `get`/`set`/`delete` 均 $O(1)$ | 替换发件人头像缓存 `avatarCache` 的淘汰逻辑；维护每用户最近浏览邮件历史（`GET /api/inbox/recent`） |
| **队列（必做）** | 单链表 `FifoQueue` | `apps/server/src/utils/ds/fifoQueue.js` | `apps/server/src/services/knowledgeLearner.js`、`knowledgeGraph.js` | 入队/出队均 $O(1)$ | 替换单用户异步增量学习任务队列，消除查重→写入并发竞态；复用为知识图谱 BFS 队列 |
| **栈（必做）** | 顺序栈 `Stack` | `apps/server/src/utils/ds/stack.js` | `apps/server/src/routes/templates.js`、`knowledgeLearner.js`、`tree.js`、`knowledgeGraph.js` | `push`/`pop`/`peek` 均 $O(1)$ | 邮件 HTML 模板标签配对提示校验（返回 `warnings`）；AI 变更回滚 LIFO 撤销栈（`GET /api/knowledge/activity/undo-stack`）；辅助大纲树构建与非递归 DFS |
| **查找（必做）** | 哈希直连 + 类 BM25 混合检索 + 二分查找 | `apps/server/src/services/knowledgeRetrieval.js`、`apps/server/src/utils/ds/search.js` | `knowledgeRetrieval.js`、`apps/server/src/routes/inbox.js` | 哈希 $O(1)$ / 二分 $O(\log n)$ | 知识库三路混合检索；`GET /api/inbox/recent?startTime=...&endTime=...` 二分区间查询 |
| **排序（必做）** | 小顶堆 `MinHeap`（Top-K）+ 稳定归并排序 `mergeSort` | `apps/server/src/utils/ds/sort.js` | `apps/server/src/services/knowledgeRetrieval.js`、`tree.js`、`stack.js`、`knowledgeGraph.js` | Top-K $O(n \log K)$ / 归并 $O(n \log n)$ | 替换知识库检索文档切片 Top-2 与候选 Top-24 的全量 `.sort()`；会话树与撤销栈稳定排序 |
| **树（必做）** | 多叉树（大纲树 + 邮件主题会话树） | `apps/server/src/utils/ds/tree.js` | `apps/server/src/routes/knowledge.js`、`apps/server/src/routes/inbox.js` | 建树与遍历 $O(n)$ | `GET /api/knowledge/documents/:id` 返回 `outlineTree`（含 DFS 后序子树计数与前序目录）；`GET /api/inbox/threads` 返回按归一化主题构建的邮件会话树 |
| **图（可选）** | 邻接表 `KnowledgeGraph` + BFS / 非递归 DFS | `apps/server/src/utils/ds/knowledgeGraph.js` | `apps/server/src/routes/knowledge.js` | $O(V + E)$ | `GET /api/knowledge/graph` 建模联系人-事项-文档关系图，支持 `?start=&depth=` 多跳查询、`?from=&to=` 最短路径及连通分量划分 |
| **其他算法（可选）** | Jaccard 相似度、滑动窗口分块、类 BM25、ReAct Agent | `knowledgeLearner.js`、`documentParser.js`、`knowledgeRetrieval.js`、`agentEngine.js` | 既有核心服务 | — | 邮件/知识去重合并、长文档 overlap 智能切片、加权词频检索与工具调用循环 |

## 2. 新增 / 扩展接口

- `GET /api/inbox/recent?limit=10&startTime=&endTime=`：按双向链表 LRU 顺序返回最近浏览邮件，支持二分查找按时间区间过滤。
- `GET /api/inbox/threads?limit=200&accountId=&keyword=`：按归一化主题返回邮件会话多叉树。（说明：`inbox_emails` 当前未存储 `In-Reply-To`/`References` 头字段，后续可扩展为基于邮件头引用链的精确挂载。）
- `GET /api/knowledge/documents/:id`：在原有返回值基础上增加 `outlineTree` 与展平目录 `outline`。
- `GET /api/knowledge/graph?start=&depth=2&from=&to=`：返回邻接表知识关系图、连通分量及可选 BFS 查询结果。
- `GET /api/knowledge/activity/undo-stack?limit=50`：按 LIFO 栈顶到栈底顺序返回当前可撤销的 AI 变更记录。
- `POST /api/templates`、`PUT /api/templates/:id`：在原有返回值基础上增加非阻塞的 `htmlValid` 与 `warnings` 标签配对检查结果。

## 3. 单元测试验证

全部数据结构模块的纯内存单元测试位于 `tests/ds.test.js`，不依赖 MySQL 或外部网络：

```bash
node --test tests/ds.test.js
```

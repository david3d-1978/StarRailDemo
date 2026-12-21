# SrData 数据服务接口文档

服务基址：`http://127.0.0.1:5290`（启动：`dataservice/SrData/bin/Release/net10.0/SrData.exe`）
数据格式：二进制 blob 均为 SRD1 容器（magic+u32头长+JSON头+16对齐二进制区），清单为 JSON
缓存：清单/blob 落盘 `data/srd-cache/`——改服务端转换逻辑后需删对应 manifest_*.json 重建

## 生产接口

### GET /srd/character/{id}
角色全量清单（模型/材质/贴图/动画剪辑blob引用+蒙皮）。例：`/srd/character/mar_7th_00`
首次构建数秒（分层合并动画），之后磁盘缓存秒回。

### GET /srd/scene/{id}
场景静态网格清单（前缀枚举模式，parts 数组：name/mesh blob/collider 标志/room 分组）+ spawn。
当前支持：`museum`、`m305`。spawn 在服务端硬编码（Program.cs）。

### GET /srd/layout/{id}
**权威布局清单**（设计数据驱动）：
- `instances[]` 包含 `a`、`pos`、`rotY`、`rotX`、可选的 `rotZ`、`scale` 和 `layer`。旋转为角度，缺省为零。
- `assets{stem}`：`{mesh:blob URL, container, mat:回退材质名, mats:逐槽材质名数组(优先)}`
- `materials{name}`：`{map/normal:贴图blob引用, colors, floats}`——真实纹理引用（externals 三级解析）
- 数据源：`data/layout/<scene>/blocks/*.json`（vendored 自 Dimbreath repo）

### GET /srd/blob/{hash}
内容寻址二进制 blob（模型/贴图/剪辑，SHA 哈希）——客户端按清单引用取

### GET /srd/health · /srd/stats
存活检查 · 索引/缓存统计

## 诊断接口

| 端点 | 用途 |
|---|---|
| `/srd/debug/cabmap?prefix=<路径>` | 构建/读取 CAB hash→容器路径反查映射（材质/纹理目录，磁盘缓存）。**服务重启后需先调一次触发内存加载** |
| `/srd/debug/prefab?path=<容器>` | prefab 结构 dump：对象层级/Transform/MeshRenderer[PathID@FileID]/externals |
| `/srd/debug/prefabmats?path=<容器>&matprefix=<前缀\|block:\|cab:>` | 材质引用解析测试：`cab:` 模式走真实 externals 链 |
| `/srd/debug/mergediag/{id}` | 动画分层合并诊断（common 剪辑命中/轨道构成） |
| `/srd/debug/allclips/{id}` | 角色全部剪辑清单（轨道计数） |
| `/srd/debug/trackpaths/{id}` | 剪辑骨骼路径覆盖 |
| `/srd/debug/clipinfo/{id}` | 剪辑 ACL 压缩统计 |
| `/srd/debug/bindings/{id}` · `/commonbindings/{clip}` | 骨骼绑定矩阵诊断 |
| `/srd/debug/skinning/{id}` | 蒙皮权重诊断 |
| `/srd/debug/scenemats` | 场景材质清单诊断 |

## 关键机制备忘

- **CAB 引用链**：跨文件引用 = `archive:/CAB-hash`；PPtr.FileID N→externals[N-1]（0=自身）
- **材质绑定优先级**：prefab externals 真实链 > stem 命名匹配（三级变体回退）
- **材质转换注意**：服务端改序列化/绑定逻辑后须删 `data/srd-cache/manifest_*.json` 重建
- 前端消费：`server.mjs /api/scene?scene=<id>` 聚合 scene+layout 清单并合并材质字典

## 网页服务适配

- 5190 的 `/api/scene?scene=museum` 并行读取两个清单。布局实例保持原值，材质统一在顶层 `materials` 查找，重名时优先采用布局版本。模型和纹理仍通过 `/srd/blob/<hash>` 读取。场景 ID 优先取 URL，其次取本机配置。
- 当前博物馆的设计坐标与已转换的静态结构、碰撞网格在 X 轴上互为镜像。网页端对博物馆实例的 X 和绕 Y 轴角度取反，保留出生点及网格顶点。若以后服务端统一了坐标，需要同步移除此转换。
- `mats` 的有效槽优先。未提供逐槽绑定时，博物馆按建筑材质表、展柜玻璃等已核实的槽位和 `mat` 解析。缺少映射的特定展品和家具使用本地材质，标记为 `material.userData.museumFallback`。其余无绑定物件可能不可见。
- `lighting` 和 `exhibitArt` 是网页服务对博物馆添加的本地可选字段。展柜投影从已提供的 PNG 读取，依照实际展柜边界布置，不会修改 5290 布局或写回缓存。

## m305 布局与夜间渲染

- 布局缓存使用 `manifest_layout_m305_v7.json`，保留旧文件。材质贴图引用增加了 `name`、`property`、`scale` 和 `offset`。CAB 映射缓存按规范化前缀生成稳定的文件名，服务重启后可复用。
- `/srd/layout/m305` 的 `lift` 单独记录升降台的 `mesh`、`mat`、`container` 和停靠结构名称 `landing`。前端从静态实例中找出两个停靠点，只移动 Lift_03_c。新增的 `bindingEvidence` 字典记录从原 prefab 核实的材质槽，`meshPathId` 以字符串保存以避免丢失 64 位精度。核对方法见 [M305.md](M305.md)。
- 解析时过滤雪层、遮蔽代理和图案遮罩，避免它们覆盖基础贴图。优先使用每个 prefab 子节点上的原始材质顺序。网页端按图集 UV 处理合并模型，石铺地面优先使用逐槽材质。铁网和灯具的 Special 贴图分别提供 Alpha 镂空和 R 通道发光。
- m305 同样将实例 X 坐标和绕 Y、Z 的角度取反，按 YXZ 顺序应用旋转。网页服务附加探索模式的夜间 V2 配置。前端不会使用展厅的反射平面或展柜灯光。
- 本机 v7 的 94 种可见资产均已核实原 prefab 绑定。屏幕的 `map` 是关屏画面，显示画面使用 `secondtex` 和 `thirdtex`。可通过 `node test-srd-scenes.mjs` 查看有本地补充材质或完全不可见的非碰撞资产数。

### m305 v7 的引用证据

- 可见资产的 `source` 为 `prefab` 或 `bounds`。前者按布局路径找到原 prefab，后者通过所有实例的边界校验复用同族模型。两类都优先使用 mesh 二进制里逐节点的 `submeshes[].material`。原有合并模型可用 `childSlots[节点名]` 单独描述屏幕等子材质。
- `bindingEvidence[stem]` 保存请求路径、实际路径、来源、候选边界误差（米）和渲染节点列表。每项 `renderers[]` 提供节点路径、模型容器、Mesh 名、字符串形式的 PathID、是否经完整表找回以及原始槽顺序。`materialSource=family` 表示同系列图集替代。`stats.unresolvedReasons` 按名称记录跳过原因，`stats.skipped` 统计跳过的实例数。
- 当精简索引缺少外部网格时，后端可按 64 位 Mesh PathID 查找与 IndexPath 同目录的 `sr_full.map`，也可用 `SrData:FullMapPath` 指定位置。读取到候选后还要在已配置的 block 目录核对 CAB、类型和对象编号。缺表时跳过该实例，已解析的布局仍然可用。新增数据后需让服务重新生成 v7 清单缓存。

- `bindingEvidence[stem].fromBundle` 表示通过同目录资源包中的完整容器键补齐 prefab。`renderers[].fullMap` 表示单个网格通过完整表找回。`stats.bindingErrors` 记录有 FBX 但无法完整解析 prefab 的原因。`cabmap_v2_*` 按序列化文件的实际容器键建表，旧缓存保留。
- 单渲染器资产保留 `mats`。多渲染器资产按各自 mesh 的子网格材质名绘制。`assets[stem].sharedCollider` 指向已核实共用同一网格的碰撞体，前端另行确认变换重合后才复用碰撞树。

# 本地 3D 原型 · 博物馆展厅

使用 Node.js 22.2+ 和 npm。首次检出后在项目根目录生成原创示例并启动服务。

```powershell
npm ci
npm run examples
npm start
```

打开 [本地 Demo](http://127.0.0.1:5190/)。默认显示原创角色与测试站台。仓库只包含示例生成器，不含游戏资源、机器配置或截图。下文的博物馆和角色实测需要自行配置本地数据。版本记录见 [开发日志](开发日志.md)。

## SrData 服务模式

先复制 `dataservice/SrData/appsettings.example.json` 为 `appsettings.json`，把 `X:/...` 换成本机数据目录，再按 [数据服务文档](dataservice/API.md) 启动 5290 服务，最后以 `npm start` 启动网页服务。两个本机配置分别选择 `"source": "service"`。在 `scene.local.json` 中用 `sceneId` 选择默认场景，URL 参数优先。

### 贝洛伯格通行

打开 [第一章地图入口](http://127.0.0.1:5190/?scene=chapter01) 从行政区广场出发。需要本机的布局、资源和 [章节拓扑](dataservice/API.md#第一章楼层连接)。

- **M** 打开地图，选择地点后可以追踪入口，或用「前往」沿路线逐站换区。亮线表示所选路线，虚线表示独立的战场预览。地图上的地点位置只表示连接关系。
- **T** 将镜头转向目标入口，方向箭头和距离指向入口或车站中途引导点，遇到台阶、围栏等需自行绕行。靠近后按 **F** 通行。电梯处优先操作电梯。**Esc** 关闭地图。
- 换区会重新加载页面。可试走行政区广场 → 宾馆大堂 → 宾馆走廊 → 宾馆客房，或从[行政区前往车站](http://127.0.0.1:5190/?scene=chapter01&goal=undercity)乘车到磐岩镇，再经[铆钉镇](http://127.0.0.1:5190/?scene=m202)进入旧武器试验场。追踪途中按 **M** 可接着走下一站。选中当前地点可取消追踪。

### 单场景调试

- [大矿区](http://127.0.0.1:5190/?scene=m201) 和 [磐岩镇](http://127.0.0.1:5190/?scene=undercity) 优先使用 RuntimeFloor 指定的出生锚点，调试自动选点可加 &entry=auto。在面板切换白天和夜晚，也可用 [夜间大矿区](http://127.0.0.1:5190/?scene=m201&time=night) 或 [夜间磐岩镇](http://127.0.0.1:5190/?scene=undercity&time=night) 直接进入。执行 `node test-large-scenes.mjs --compare` 可复测同机位的绘制成本，以及移动、返程和复位。
- [机械屋](http://127.0.0.1:5190/?scene=machinehouse) 和 [歌德宾馆](http://127.0.0.1:5190/?scene=hotel) 使用通用布局加载器。宾馆左上角可切换 [大堂](http://127.0.0.1:5190/?scene=hotel_lobby)、[走廊](http://127.0.0.1:5190/?scene=hotel_corridor)、[客房](http://127.0.0.1:5190/?scene=hotel_room)，切换时重新加载对应区域。新场景的布局目录和排查方法见 [通用场景接入](dataservice/API.md#通用场景接入)，本地回归命令为 `node test-interiors.mjs`。
- [博物馆](http://127.0.0.1:5190/?scene=museum) 使用通用布局渲染和服务端 V2 环境。在「环境」中可切换光照。默认从章节入口进入，已有存档时恢复当前位置。可用[展厅调试入口](http://127.0.0.1:5190/?scene=museum&entry=layout)直接检查展柜玻璃与地板反射。服务模式不加载旧版展柜投影和镜像平面。
- [后室动态投影](http://127.0.0.1:5190/?scene=museum&entry=projection) 的调试站位由原始投影平面和碰撞地面计算。在面板的「投影片组」中切换三组原图或第三组的男主版本。H 隐藏面板，「暂停」冻结换页和胶片效果。运行 `node test-projection.mjs` 检查贴图、切换曲线、替换图和光束。
- [旧武器试验场](http://127.0.0.1:5190/?scene=m305) 从铆钉镇方向的原始入口进入。可选[上层起点](http://127.0.0.1:5190/?scene=m305&entry=upper)，也可以直接测试 [升降台前](http://127.0.0.1:5190/?scene=m305&entry=lift)、[下层擂台](http://127.0.0.1:5190/?scene=m305&entry=ring) 或 [原始楼梯](http://127.0.0.1:5190/?scene=m305&entry=stairs)。选择测试起点会重新加载场景，乘梯过程中保持同一场景。
- 从上层入口沿中央楼梯下行，按右上角提示用 G 转动镜头，用 W 前往下一处路标。到升降台前，若平台不在本层，按 F 呼叫。走入发光圆环按 F 乘梯。到站后向前出梯，再沿桥前进，走金属坡道上擂台。G 只调整朝向，F 和 G 的提示按钮也可以点击。H 隐藏面板和指引。
- `node test-lift.mjs` 从上层步行到擂台并返回，`node test-lift.mjs --call` 从下层验证呼梯与空井防护。`node test-lift.mjs --video --roundtrip` 录制完整往返到 `data/checks/lift-trip.mp4`。详见 [m305 资源与通行核查](dataservice/M305.md)。
- m305 从同一 `environmentRoot` 读取 `Chap01_CloseView_ADV_Area_M305_01_Night.enviroProfile.V2Profile.json`。面板可切换夜间环境与直接 PBR 对照，调整曝光补偿和辉光。灯具局部补光、擂台两侧颜色、天空渐变、灯箱和屏幕画面为本地适配。缺少夜间配置时保留直接渲染。
- 运行 `node test-footing.mjs`，在擂台对照蒙皮脚部顶点和可见擂台网格，检查 297 帧待机、步行、跑步、转身与起停过渡。可加 `--video` 录制 `data/checks/m305-motion.mp4`。
- 服务模式下运行 `node test-srd-scenes.mjs`，对照 5290 布局检查浏览器中的实例、网格请求、材质回退、角色比例、展柜碰撞及两场景隔离。运行 `node capture-motion.mjs --museum --srd` 输出 `data/checks/srd-museum.mp4`。录像使用固定时间步长，需要 Chrome 和 FFmpeg。

## 本地文件模式的博物馆实测

本机 `scene.local.json` 中的 profile 为 museum，root 为 `./data/scene/export_stt_museum/assets/asbres/stages/originalrespos/chapter01/_dependencies`。出生点 [4.3, 1, -6.5]，朝向 yaw 0，加载范围 range 34。落地后 Y 为 0.67。进入后按 W 向展厅深处走，按 S 可经过门洞前往入口大厅。H 隐藏检查面板。

- [museum.mjs](museum.mjs) 按已有坐标组织 Lobby_01、Lobby_02、BackRoom、ShowRoom、StorageRoom、RepairRoom 和 Corridor 七个分块。Ground、AirWall 和 Camera 网格分别用于落地、角色阻挡和镜头。走廊缺少 Camera 网格，镜头使用该区空气墙。
- [gallery.js](gallery.js) 读取打包的颜色、金属度、法线、平滑度和展图。OBJ 没有 MTL，材质槽是按子网格 UV 推断的。原始资料没有完整的 prefab 变换。门、标牌等采用估计摆位，地毯纹样、展柜、展框、局部灯具和反射为补建。局部可能有空缺、贴图错配或空气墙与可见物不完全重合。展厅二层没有独立的可行走地面，当前只验收一层。没有把这组 chapter01 博物馆素材认作黑塔空间站。
- 启动服务后运行 `node test-museum.mjs` 测试真实导出素材的加载、撞展柜、滑动、跨房间和台阶。运行 `node capture-motion.mjs --museum` 生成 15.5 秒的固定步长 WebGL 录像 data/checks/museum.mp4。场景、角色和本机配置均不列入版本控制。

### 展厅光照与新增素材

- 本机配置的可选 `artRoot` 指向 `./data/scene/export_env_art/assets/asbres/spriteoutput`。服务只索引 12 张指定图片。主展柜沿用 Museum_projector_photo。小展柜端面展示 PicItem150063–150066、150074–150077 的八张石板图，侧面展示 PicMuseumSubMission01、02、05。IconBillboardMuseum 用于展厅面板。展位由本项目安排，没有原版物品和展框的对应表。
- 在 `scene.local.json` 中设置 `environmentRoot` 为 `./data/scene/export_env_art/assets/asbres/stages/outputs/chapter01/enviroprofile`。[env-profile.mjs](env-profile.mjs) 在请求 `/api/scene` 时读取指定的三个 V2 文件，更新导出后刷新页面即可。默认使用 `Chap01_CloseView_ADV_INT_Museum_01_Day.enviroProfile.V2Profile.json`。面板的“展厅光照”可切换广场白天、广场夜晚和三个手调预设。鼠标悬停在“导出 V2”上可查看文件名。缺少博物馆配置或只有对象头时回退到深蓝展厅。
- 博物馆白天的场景方向光为黑色，角色主光为白色。[atmosphere.js](atmosphere.js) 分开应用两组方向、颜色和强度。当前导出的环境强度为 0.4，距离雾范围 0–100、密度 0.5，高度雾密度 0.3，曝光 +0.15，镜面反射缩放 0.75。材质按配置的漫反射和镜面缩放渲染。雾色优先用固定向量，缺失时采样同名渐变。
- Three.js 用半球光近似环境渐变，距离雾和高度雾使用自定义衰减，曝光按 EV 换算。展柜点光和脚下接触阴影为本地实现。
- PackAlbedoMetal 以 sRGB 读取颜色，Alpha 作为线性金属度。PackNormalSmooth 以线性数据读取法线和光滑度。将光滑度转成粗糙度后，按材质设置的范围调节。材质 JSON 有对应的缩放或颜色参数时读取，缺失的参数和没有法线图的表面采用手调值。角色光照贴图只供角色使用。

### 后处理、地板反射与楼梯

- 在“展厅光照”选择渲染方式。默认用 SSR + 平面补全，也可以单独查看 SSR 或平面反射。“旧版对照”保留上一版辉光、调色和反射平面。中性对照沿用旧版直出。广场昼夜配置的 SSRIntensity 均为 0，手动拉高地面反射后可比较不同方式。
- [post.js](post.js) 在不透明颜色缓冲的 Alpha 中标记启用 `_EnableSSR` 的水平石材和木地板，同时写入由平滑度贴图计算的粗糙度。半分辨率 SSR 沿视空间反射方向投影，每条射线最多走 42 步，再二分细化 5 次。用深度误差和屏幕边缘距离降低置信度。镜像相机只补全 Y = 0.67 的大厅地板，其他高度依赖屏幕内命中。地毯、展台和楼梯不参与地面反射。没有历史帧累积，细小高光在运动时仍可能闪动。
- 博物馆配置中 SSRIntensity 为 1、SSRRoughnessBias 为 0、SSRProbeAdd 为 1。这里分别映射为初始反射强度的倍率、粗糙度偏移和未命中时的补全权重。原始反射探针未导出。混合模式需要额外绘制镜像视角，单独使用 SSR 可省去这次绘制。
- LEVEL_ADJUST_ON 开启时，读取 LevelShadow、LevelMid、LevelHighLight 和阴影、高光颜色。博物馆色阶是 0、0.55、1。中间调曲线、冷暖分区、暗角、高光压缩和五级降采样 Bloom 由本项目实现。颜色分级为 0 时保留曝光及输出高光压缩。V2 引用了 `Stages/Outputs/Common/Prefabs/DefaultPostProcessVolume.prefab`，当前导出缺少此文件对应的 Volume Profile、有效的 Bloom 数值和调色 LUT。
- 两个大厅的多组台阶和墙板共用 OBJ 材质槽。按梯段宽度和踏步尺寸拆分三角形，重排 UV 后复用 Marble_01，并补画踏步边线和踢脚线。没有修改原始 OBJ 和碰撞体。精确核对需要 MeshRenderer 的材质槽顺序、材质贴图引用和缩放偏移。

## 本地场景与碰撞

服务读取项目根目录的 `scene.local.json`，也支持通过 `SCENE_CONFIG` 指定配置文件。没有配置时显示测试站台。示例见 [scene.local.example.json](scene.local.example.json)。目前支持已导出的静态模型与布局，未实现游戏安装包直读。

- `root` 是场景目录，模型、贴图、碰撞网格路径都相对它填写。优先使用内嵌贴图的 GLB，也可用 FBX 和纯几何 OBJ。FBX 外部贴图放在分块的 `textures` 文件名数组里。服务只索引清单声明的文件，浏览器从 `/api/scene` 获取清单，通过 `/map/` 的资源 ID 按需读取。
- 坐标为 Y 向上、米制。每块的 `position` 为世界平移，`rotation` 为 XYZ 角度，旋转顺序 YXZ，`scale` 为统一比例。保留模型内部节点变换。出生点 `spawn` 填脚下地面上方的 XYZ，`yaw` 为起始朝向角度。地面检测从出生点上方 0.22 米到下方 4 米。
- `center` 为分块世界 XZ 中心，`radius` 应覆盖水平范围。靠近到半径加 `range` 时加载，离开时留出缓冲区再卸载。出生点的地面常驻。模型和碰撞同时加入，未加载地面处停步。
- `collider` 为 true 时使用模型三角面，为 false 时只显示，也可指定独立的简化碰撞模型。人物使用半径 0.285 米的竖直胶囊，支持沿墙滑动、坡面跟随和低台阶。当前仅支持静态表面，无跳跃、坠落和动态刚体。
- `npm run test:scene` 用临时两块 GLB 与单独的 OBJ 碰撞体，在 Chrome 中验证按需加载、过缝、挡墙、滑动、复位、卸载及重载。测试不改本地场景配置，不能代替真实地图验收。

## 操控

进入场景后采用背后跟随视角。用 WASD 相对镜头移动，默认跑步。每按一次 Shift 切换步行和跑步，松开后保持当前模式。站定后按 Q 或 E 向左或向右转 90°。跑步中反向输入会刹步掉头。松开方向键减速停步，重新输入可以随时打断。拖动鼠标环绕，滚轮缩放，R 把镜头转回角色身后，H 切换界面。点「近景」查看正面，按移动键返回跟随。

镜头以控制器的位置为基准，跑步时增加前视距离和视场角。灯柱和护栏离角色过近又挡住视线时会暂时淡出。为了测试连续跑动，站台沿纵向扩展到 30 米。

## 运行

生成示例后，可用 PowerShell 切换到原创机器人。

```powershell
$env:CHARACTER_DIR = '.\samples\robot'
npm start
```

打开 [云海驿站](http://127.0.0.1:5190/)。可通过 PORT 更改端口。把 CHARACTER_DIR 改为一个角色的资源目录，重启服务即可。配置的是服务器进程的环境变量。

长期使用可直接创建项目根目录下的 `character.local.json`，指定角色目录。

```json
{ "root": "./data/MyCharacter" }
```

完整示例见 [character.local.example.json](character.local.example.json)。root 支持绝对路径或相对项目工作目录的路径。Windows JSON 可用正斜杠。配置优先级依次为 CHARACTER_DIR（只取此目录，忽略配置文件中的其他字段）、CHARACTER_CONFIG 指定的 JSON 文件、character.local.json、内置角色。在当前 PowerShell 执行 `Remove-Item Env:CHARACTER_DIR -ErrorAction SilentlyContinue` 可在下次启动时恢复文件配置。

## 切换与刷新

- 在模型下拉框选择 FBX 或 GLB，切换时页面重新加载。URL 中的 model 选择优先于配置的 model，回到根地址可恢复默认模型。默认按名称排序取第一个。使用同一目录的模型共享动作和材质配置。
- 打开动作下拉框可预览内嵌片段和外部 .anim。选择“自动 · 跟随移动”恢复自动播放。初始加载选中模型、材质、引用的贴图和配置的移动片段。其他外部动作第一次预览时读取，当前页面缓存。没有可用动作时仍能查看和移动静态模型。
- 点击“重新读取”重新扫描配置及文件，刷新后回到初始机位。磁盘文件没有后台监听。目录只需指向解出的模型及其配套文件，服务不处理游戏包、Unity 工程依赖或加密文件。
- 服务只监听 IPv4 回环地址。/api/character 仅返回相对文件名、资源 ID 路由和渲染配置。/assets/ 下只接受当前索引内的 ID，跳过符号链接和隐藏名称，读取前核对真实路径。请只配置可信角色目录，避免把整个磁盘加入索引。材质、骨骼、动作引用均用相对路径或名称。

## 模型与材质

FBX 使用 Three.js FBXLoader。GLB 使用 GLTFLoader，建议使用内嵌资源。外部 PNG 优先按相对路径匹配，其次尝试唯一同名文件。若没有漫反射图，会尝试与材质同名的 PNG。height 指自动落地后模型高度（米），yaw 为额外绕 Y 轴旋转的角度。页面显示模型的材质名，✓ 表示存在颜色贴图槽。

支持自动发现 material/ 或 materials/ 下的 JSON、以 .material.json 结尾的文件，以及配置 materials 显式引用的 JSON。按 name、m_Name 或文件名匹配，重名时可在配置里为材质指定文件。每个文件描述一种材质：

```json
{
  "name": "Coat",
  "map": "textures/coat.png",
  "normalMap": "textures/coat_normal.png",
  "color": "#ffffff",
  "doubleSide": true,
  "opacity": 1,
  "alphaTest": 0.4
}
```

配置中的 materials 也可直接写成 `{"Coat":{"map":"textures/coat.png"}}`。贴图路径相对 root。可读取部分 Unity m_SavedProperties 常见字段（_MainTex、_BaseMap、_BumpMap、_Color、_BaseColor、_Cutoff）。仅有 GUID 或数字资源 ID 的贴图引用需手动指定 PNG。不会自动还原自定义着色器。

## 动画兼容性

- clips.idle、clips.walk 填模型内片段名或相对 root 的 .anim 完整路径。省略时从名称中匹配 Idle、Stand、Wait 和 Walk。建议选择原地动作，动画中的根位移会与 WASD 叠加。
- 支持 Unity AnimationClip 文本 YAML 或相同字段的 JSON，普通文本上限 64 MiB，识别到逐帧烘焙的 Unity 导出格式时按块读取，上限 256 MiB。读取 m_PositionCurves、m_RotationCurves、m_EulerCurves、m_ScaleCurves 以及 m_FloatCurves、m_EditorCurves 中的常见局部 Transform 分量。按关键帧线性插值或四元数球面插值，未还原切线、事件或循环设置。所有预览循环播放。
- 骨骼优先匹配层级路径，再尝试唯一叶节点名。可用 `"bones":{"Source/Neck":"Rig/NeckJoint"}` 指定从动画路径到模型节点的映射。不做骨架重定向。mirrorX 默认为 true，适用于需要镜像 X 轴的 Unity 坐标；已经转换过时可设为 false。positionScale 将动画位移换算为模型原始单位，例如米转厘米填 100。
- 暂不支持二进制动画、压缩曲线、Humanoid Muscle、表情及材质动画。缺少骨骼时跳过未绑定轨道并在页面提示。动作读取失败可继续选择其他片段。

## 验证

运行 `npm test` 通过系统 Chrome 和临时服务测试。使用独立临时目录，不读取用户配置。覆盖 GLB 回归、FBX 关节、PNG 贴图、材质 JSON、Unity 文本动画、切换模型、移动、无效动画和缺文件恢复。测试样例为原创刚性关节 FBX 与蒙皮 GLB，实际素材的测试独立运行。可用 `npm run sample` 重新生成 samples/robot 文件，用 `node generate.mjs` 重新生成 porter.glb。

测试截图写入本地的 `robot-preview.jpg` 和 `preview.jpg`。

### 本地角色实测

本机 character.local.json 已选择 data/avatar_00 下的默认角色 FBX。直接运行 npm start，原先设置过 CHARACTER_DIR 的终端需先清除该临时覆盖。配置和 data/ 均已加入 .gitignore。保持服务运行，在另一个终端执行 node test-local.mjs 可复测并写入 data/checks/。

- meshes 按网格指定材质名，数组表示横向 UV 分区，false 隐藏辅助网格。Body 使用两张颜色贴图，Face 和 Hair 各使用一张。fill 控制对照材质的补光比例。
- 烘焙动画按路径名称或 Unity 路径 CRC32 绑定。默认 Ani_StandBy 保留原始骨骼轨道。本机配置的 15 个移动相关片段分批预载，其余按预览请求加载。移动切换采用可打断的混合。步行从待机渐入，跑步有独立的 Run_BS 起步，按步态选择 WalkStop、RunStop 和转向片段。
- Adv_Ani_Walk 的 472 条 Transform 曲线中不包含髋、膝、踝、肩、肘的主旋转。针对 Main/Root_M 米制骨架，supplement 读取骨盆 RootT、RootQ 和移动 MotionT、MotionQ。四个关节修正形变通道驱动模型形变，同时作为估算屈伸的依据。逆向运动学补齐缺失的四肢旋转，原有轨道优先。步行和跑步的原始循环位移分别约为 1.28 米和 3.41 米。缺少直接轨道的片段只能近似表现，可能有少量滑步和衣物穿插。
- node test-local.mjs 通过本机 5190 端口验证动作切换和镜头控制。可选运行 node capture-motion.mjs，通过独立临时端口和无头 Chrome 按固定时间步长录制 data/checks/movement.mp4，需安装 FFmpeg 并启用 libx264。录像展示交互过程，不代表机器的实时帧率。
- 138 份 .anim 均完成解析检查，其中包含相机及特效片段。Chrome 实测了待机、W 键移动、复位和约 183 MB 的 Idle_Show_01 预览，未逐一验证其余片段的画面。

### 卡通着色与对照

三月七的本地配置默认开启卡通着色。点「暂停」和「近景」，再点「原材质」或「卡通」可固定姿势对比。面板可以调光源方向、冷暖色带、发丝高光、阴影强度并开关描边。原材质指项目此前的贴图与 Lambert 补光。

- [toon.js](toon.js) 使用 Three.js 蒙皮和变形渲染。materials 中的 toon.kind 分为 body、hair、face。mask 指向非颜色数据的光照贴图，ramp 是冷暖色带的公共路径前缀。衣料分区取自光照贴图的 alpha 通道，头发高光结合视线、光向和发束遮罩。描边使用反向外壳，共享动画骨架。
- 导出目录缺少独立 FaceMap。面部明暗由头骨局部坐标近似，额前阴影来自每帧渲染的 512×512 头发深度图。整体是按现有素材和参数重写的近似效果，未使用原游戏着色器代码，未加入表情驱动。
- node test-local.mjs 会在同一动画帧、同一机位检查材质和控件，保存 data/checks/baseline.png、shader.png 和 side-light.png，并继续实测行走与大动画。

角色、骨骼、动画与出处字段可参考 [角色清单示例](character.example.json)。文件仅描述数据结构，不附模型。

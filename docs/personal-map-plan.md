# 个人地图服务升级方案（/trip）

> 目标：把现有的「出行攻略」升级为一个自用、轻量、数据可控的个人地图工作台。
> 原则：高德免费接口优先、个人规模、SQLite 本地存储、不引入企业级组件。
> 说明：本文是开发前方案，确认后再动代码；不含任何服务器操作。

## 实施进度

- **2026-11-07：阶段 0 + 阶段 1 已完成（仅本地，未部署）**
  - `storage.py` 新增 `map_places` / `map_routes` / `map_route_runs` / `map_checkins` / `map_cache` / `map_api_usage` 表，以及地点 CRUD、缓存和配额函数。
  - 新增 `map_common.py`（服务端高德请求、SQLite 缓存、每日配额计数、地理编码 / 逆编码 / POI 搜索）。
  - 新增 `map_places.py`：地点列表、新增、修改、删除、地址解析、POI 搜索、地图状态接口。
  - 「我的地点」支持筛选、分类、地图标记、编辑、删除。
  - **2026-11-07 产品范围调整：`/trip` 只保留「我的地点」**。行程规划、通勤路线、足迹的 Tab 和前端入口已去掉，页面直接打开地点收藏；原行程规划后端接口暂留未删，避免丢历史数据，后续确认不用再清理。
  - **2026-11-07 布局调整：地图铺满视口**。桌面端左侧悬浮可折叠面板（搜索、添加、列表），手机端变成底部抽屉；顶部保留返回、配置状态和搜索入口。
  - 新增 `tests/test_map_places.py`；全量测试 103 个通过。
  - 浏览器定位已接入 WGS84 → GCJ-02 转换：`trip.js` 标记 `origin_coordsys='gps'`，服务端调用高德坐标转换后再逆编码 / 算路线；从「我的地点」带入的坐标标记为 `gcj02`，不重复转换。
  - 尚未实现：阶段 2 通勤路线、阶段 3 足迹、阶段 4 导出 / 配额界面整合。

---

## 一、需求分析

### 1.1 现状

现有 `/trip` 已经具备：

- 起点 → 目的地的路线查询（驾车 / 公交 / 步行 / 骑行）
- 按日期查天气
- 目的地周边景点 / 餐饮 POI 候选
- AI 只从候选里选点、写理由；时间由服务端重算
- 行程保存到 `history` 表（`tool='trip'`），支持历史、深链、导出

它的定位是「一次性行程规划」，还没有长期沉淀的个人地图数据。

### 1.2 本次目标

在 `/trip` 内升级为四个相互联动的部分：

| 模块 | 解决的问题 | 数据是否长期保存 |
|---|---|---|
| 行程攻略 | 周末 / 出差怎么玩 | 已有，保存在 `history` |
| 常用地点 | 家、公司、常去的店、客户地址 | 是，可增删改查 |
| 路线与通勤 | 固定路线存下来，记录实际耗时 | 是，路线 + 多次运行记录 |
| 足迹 / 打卡 | 去过哪里、什么时候去的 | 是，按日期回顾 |

### 1.3 典型场景

1. **通勤**：保存「家 → 公司」的驾车 / 公交路线，每次记录实际耗时，月底看计划和实际差多少。
2. **周末出行**：从常用地点里直接选起点，生成行程，不再每次手打地址。
3. **出差**：把客户地址、酒店收藏成地点，按分类在地图上查看，规划当天路线。
4. **回顾**：按月份查看打卡点，知道自己活动范围，不需要后台持续定位。

### 1.4 明确不做

- 不做多人协作、社交分享、公开地图。
- 不做后台 GPS 轨迹记录（耗电、隐私风险大）；足迹靠手动打卡。
- 不做离线瓦片自托管（授权和体积都不划算）。
- 不存照片 / 视频（沿用服务器不存媒体的约束）。
- 不做企业级高并发、分布式、PostGIS 集群。

### 1.5 验收标准

- 所有地图数据按登录用户隔离，互相不可见。
- 地点、路线、打卡都能增删改查，刷新后仍在。
- 地图上的标记、路线、足迹与数据库一致。
- 高德 POI 搜索只在用户明确点击时触发，并有配额计数。
- 桌面和手机浏览器都能正常操作，无横向溢出。
- 不配置高德 Key 时，页面仍可打开并明确提示哪些功能不可用。

---

## 二、技术选型

### 2.1 地图服务商

| 方案 | 免费额度（个人，参考） | 国内 POI / 路线 | 隐私 | 接入成本 | 结论 |
|---|---|---|---|---|---|
| **高德开放平台（主推）** | 基础 LBS 约 5000 次/天；POI 搜索最紧，官方文档约 100 次/天，控制台口径约 5000 次/月 | 强 | 请求发往高德 | 已接入，最低 | **继续使用** |
| 腾讯位置服务 | 个人额度相近 | 强 | 请求发往腾讯 | 需重写封装 | 备选 |
| 百度地图 | 个人额度相近 | 强 | 请求发往百度，BD-09 坐标 | 需重写封装 | 备选 |
| OSM + Leaflet | 完全免费 | 国内 POI 和路线弱 | 高，可自托管 | 中 | 仅作隐私优先备选 |
| Mapbox | 有免费额度但需绑卡 | 国内数据弱 | 请求发往国外 | 中 | 不推荐 |

**结论**：继续以高德为事实来源。现有 `trip.py` 的封装、缓存和错误处理可以复用，升级成本最低。

> 配额以高德控制台「配额管理」为准，且会随账号认证类型调整。本文所有数字只用于设计余量，不作为承诺。

### 2.2 页面结构

| 方案 | 优点 | 缺点 | 结论 |
|---|---|---|---|
| **`/trip` 单页 + 四个 Tab（推荐）** | 复用现有页面和地图实例；切换不刷新；移动端体验统一 | 单页 JS 会变大，需要拆模块 | **采用** |
| `/trip` 作为入口 + 四个子页面 | 每页职责单一 | 地图重复初始化，导航跳转多 | 备选 |
| 独立新建 `/map` | 与行程解耦 | 与「升级现有 /trip」的目标不符，入口分散 | 不采用 |

**结论**：`/trip` 顶部放四个 Tab：`行程规划 / 我的地点 / 通勤路线 / 足迹`。用 `#plan`、`#places`、`#routes`、`#footprints` 做前端路由；已有 `?r=<id>` 深链保持不变。

### 2.3 前端地图库

| 方案 | 优点 | 缺点 | 结论 |
|---|---|---|---|
| **高德 JS API 2.0（推荐）** | 与 Web 服务同一坐标系；标记、聚合、热力图、路线绘制开箱即用 | 依赖高德 | **采用** |
| Leaflet + OSM | 轻、开源、可换瓦片 | 国内 POI 弱；与高德坐标需转换 | 备选 |
| MapLibre GL | 矢量、可自托管 | 配置重，个人项目收益低 | 不采用 |

### 2.4 存储

| 方案 | 优点 | 缺点 | 结论 |
|---|---|---|---|
| **SQLite 新增业务表（推荐）** | 已有 `storage.py`；可查询、可索引；备份就是一个文件 | 需要写建表和 CRUD | **采用** |
| 继续塞进 `history` 的 JSON | 改动最小 | 追加型结构，不适合频繁编辑和筛选 | 不采用 |
| JSON 文件 | 最简单 | 并发写、查询、损坏恢复都差 | 不采用 |
| PostgreSQL / PostGIS | 地理查询强 | 个人规模过度设计，运维成本高 | 不采用 |

### 2.5 地理编码调用位置

| 方案 | 优点 | 缺点 | 结论 |
|---|---|---|---|
| **服务端 Web 服务 API（推荐）** | Web Key 不下发；可缓存、可计数、可限流 | 多一次服务端请求 | **采用** |
| 浏览器 JS 插件 | 少一次转发 | Key 暴露面更大；无法统一缓存和配额控制 | 仅用于地图展示相关 |
| 混合 | 灵活 | 两套逻辑，难维护 | 不采用 |

**结论**：地址解析、POI 搜索、路线规划全部走服务端；浏览器只负责显示和交互。

---

## 三、架构设计

### 3.1 总体结构

```
浏览器（Jinja 页面 + 原生 JS + 高德 JS API 2.0）
  /trip 单页
  ├─ #plan        行程规划（复用现有）
  ├─ #places      常用地点
  ├─ #routes      通勤路线
  └─ #footprints  足迹打卡
        │ fetch
        ▼
FastAPI（trip.py + 新增 map_places.py / map_routes.py / map_footprints.py）
  ├─ 参数校验、用户隔离、配额计数
  ├─ storage.py → SQLite（data/app.db）
  ├─ 高德 Web 服务（服务端 AMAP_WEB_KEY）
  └─ LLM（仅行程规划写理由，可不用）
```

**职责边界**：

- 高德：坐标、地址、路线、距离、耗时、天气、POI。
- 服务端：校验、缓存、重算时间、配额控制、用户隔离。
- 模型：只在行程规划里选候选点、写理由；不上传精确住址和坐标。
- 前端：展示、交互，不直接调用带 Web Key 的接口。

### 3.2 数据模型

新增四张表，全部带 `user` 字段；`storage.SCHEMA` 用 `CREATE TABLE IF NOT EXISTS` 追加，不破坏现有库。

```sql
CREATE TABLE IF NOT EXISTS map_places(
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    user       TEXT NOT NULL,
    name       TEXT NOT NULL,
    address    TEXT NOT NULL DEFAULT '',
    lng        REAL NOT NULL,
    lat        REAL NOT NULL,
    city       TEXT NOT NULL DEFAULT '',
    district   TEXT NOT NULL DEFAULT '',
    adcode     TEXT NOT NULL DEFAULT '',
    category   TEXT NOT NULL DEFAULT 'other',  -- home/work/food/scenic/other
    tags       TEXT NOT NULL DEFAULT '[]',
    note       TEXT NOT NULL DEFAULT '',
    source     TEXT NOT NULL DEFAULT 'manual', -- manual/geocode/poi/checkin
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_map_places_user
    ON map_places(user, category, updated_at DESC);

CREATE TABLE IF NOT EXISTS map_routes(
    id             INTEGER PRIMARY KEY AUTOINCREMENT,
    user           TEXT NOT NULL,
    name           TEXT NOT NULL,
    mode           TEXT NOT NULL DEFAULT 'driving',
    origin_name    TEXT NOT NULL DEFAULT '',
    origin_lng     REAL NOT NULL,
    origin_lat     REAL NOT NULL,
    dest_name      TEXT NOT NULL DEFAULT '',
    dest_lng       REAL NOT NULL,
    dest_lat       REAL NOT NULL,
    origin_place_id INTEGER,
    dest_place_id   INTEGER,
    distance_m     INTEGER NOT NULL DEFAULT 0,
    duration_min   INTEGER NOT NULL DEFAULT 0,
    polyline       TEXT NOT NULL DEFAULT '',   -- 高德返回的坐标串
    steps          TEXT NOT NULL DEFAULT '[]',
    created_at     TEXT NOT NULL,
    updated_at     TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_map_routes_user
    ON map_routes(user, updated_at DESC);

CREATE TABLE IF NOT EXISTS map_route_runs(
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    user       TEXT NOT NULL,
    route_id   INTEGER NOT NULL,
    ran_on     TEXT NOT NULL,                  -- YYYY-MM-DD
    actual_min INTEGER NOT NULL DEFAULT 0,
    note       TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_map_runs_route
    ON map_route_runs(user, route_id, ran_on DESC);

CREATE TABLE IF NOT EXISTS map_checkins(
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    user        TEXT NOT NULL,
    place_id    INTEGER,
    name        TEXT NOT NULL,
    lng         REAL NOT NULL,
    lat         REAL NOT NULL,
    checkin_on  TEXT NOT NULL,                 -- YYYY-MM-DD
    note        TEXT NOT NULL DEFAULT '',
    tags        TEXT NOT NULL DEFAULT '[]',
    created_at  TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_map_checkins_user
    ON map_checkins(user, checkin_on DESC);
```

设计说明：

- **路线保存快照**：即使起点 / 终点地点后来被删除，路线仍然可读；`origin_place_id` 只做关联提示，不做级联删除。
- **实际耗时不覆盖计划耗时**：`map_routes.duration_min` 是高德计划值，`map_route_runs.actual_min` 是实际记录，两者分开统计。
- **打卡不存轨迹**：只存单点，符合隐私最小化。
- **个人规模不做地理索引**：几千个点前端直接渲染即可；超过 1 万再考虑网格聚合。

### 3.3 后端模块

建议把现有 `trip.py` 保持为行程规划，新增：

| 文件 | 职责 |
|---|---|
| `map_common.py` | 高德请求封装、缓存、配额计数、坐标校验、用户隔离公共函数 |
| `map_places.py` | 地点 CRUD + 地理编码 / POI 搜索 |
| `map_routes.py` | 路线 CRUD + 运行记录 |
| `map_footprints.py` | 打卡 CRUD + 足迹统计 |
| `trip.py` | 现有行程规划，改为复用 `map_common` 的高德请求与缓存 |

如果不想拆太多文件，也可以先都放在 `map_service.py`，但路由建议分开，便于测试。

### 3.4 API 设计

保持现有 `/trip/api/*` 不变，新增：

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/trip/api/places` | 列表，支持 `q`、`category` |
| POST | `/trip/api/places` | 新增地点；地址由服务端地理编码，或传坐标由服务端逆编码 |
| PATCH | `/trip/api/places/{id}` | 改名、改分类、改备注；改地址则重新编码 |
| DELETE | `/trip/api/places/{id}` | 删除 |
| POST | `/trip/api/places/geocode` | 地址 → 候选坐标（显式触发） |
| GET | `/trip/api/places/search` | POI 关键字搜索（显式触发，配额最敏感） |
| GET | `/trip/api/routes` | 路线列表 |
| POST | `/trip/api/routes` | 两个地点 / 坐标 + 交通方式 → 高德路线 → 保存快照 |
| DELETE | `/trip/api/routes/{id}` | 删除路线及其运行记录 |
| GET | `/trip/api/routes/{id}/runs` | 运行记录 + 统计（平均、最快、最慢） |
| POST | `/trip/api/routes/{id}/runs` | 记录一次实际耗时 |
| DELETE | `/trip/api/routes/{id}/runs/{run_id}` | 删除一条记录 |
| GET | `/trip/api/checkins?from=&to=` | 按日期范围查打卡 |
| POST | `/trip/api/checkins` | 新增打卡 |
| DELETE | `/trip/api/checkins/{id}` | 删除打卡 |
| GET | `/trip/api/map/status` | 地图相关配额和 Key 状态（不泄露 Web Key） |

**统一返回**：`{"ok": true, ...}` 或 `{"ok": false, "message": "人话错误"}`；错误不抛 500 给用户。

### 3.5 前端结构

现有 `static/trip.js` 继续保留行程逻辑，但建议拆成：

```
static/trip/
  core.js        API 封装、toast、格式化、Tab 切换
  map-core.js    高德 JS 加载、单例地图、标记、折线、fitView
  plan.js        行程规划（现有逻辑迁入）
  places.js      地点收藏
  routes.js      通勤路线
  footprints.js  足迹打卡
```

不引入构建工具，继续用原生 `<script>` + `window.TBMap` 命名空间，和现有项目风格一致。

地图只初始化一次；切换 Tab 时复用同一个实例，只换标记和视野。高德 JS 懒加载：只有页面出现地图区域时才加载，避免首屏多一次请求。

### 3.6 坐标系统一（重要）

高德使用 **GCJ-02**。浏览器 `navigator.geolocation` 返回的是 **WGS84**，直接拿去高德逆编码会产生几十到几百米偏移。

处理方式（二选一）：

1. 使用高德 JS API 的 `AMap.Geolocation` 插件定位，返回 GCJ-02 坐标；
2. **已采用**：调用高德坐标转换接口，把浏览器 GPS 坐标转成 GCJ-02 后再使用。

现有 `/trip` 的浏览器定位已修正：前端把来源标记为 `gps`，服务端转换后再逆编码 / 算路线；从地点收藏带入的坐标标记为 `gcj02`，不会重复转换。所有入库坐标必须是 GCJ-02。

---

## 四、实现步骤

### 阶段 0：地基（先做，不新增高德调用）

**交付物**

- `storage.py` 增加四张表和对应 CRUD 函数。
- `map_common.py`：高德请求、缓存、配额计数、坐标校验。
- `/trip` 页面改成四个 Tab 的骨架，地图区域可显示空状态。
- 现有行程功能不受影响，`?r=` 深链继续可用。

**验收**

- 新表自动建好，旧库无需迁移。
- 四个 Tab 能切换，刷新后不报错。
- 现有 91 个测试全部通过。

**示例：storage 入口**

```python
# storage.py
def map_place_add(user, name, lng, lat, **fields):
    ...
def map_place_list(user, q='', category='', limit=200):
    ...
def map_place_update(user, place_id, **fields):
    ...
def map_place_delete(user, place_id):
    ...
```

### 阶段 1：常用地点

**交付物**

- 地点列表、搜索、新增、编辑、删除。
- 支持按分类筛选：家 / 公司 / 餐饮 / 景点 / 其他。
- 地图上按分类显示标记，点击弹出地址和备注。
- 一键把地点设为行程的起点 / 终点。
- 地址解析和 POI 搜索都由服务端调用高德。

**验收**

- 新增地址后能在地图上看到正确位置。
- 删除地点后地图标记同步消失。
- 不同用户的同名地点互不可见。
- POI 搜索只在点击按钮时发起，连续点击有缓存。

**示例：FastAPI 路由**

```python
@router.post('/trip/api/places')
async def place_add(request: Request) -> JSONResponse:
    user = _user(request)
    body = await _body(request)
    name = _clean(body.get('name'), 80)
    address = _clean(body.get('address'), 120)
    lng, lat = _num(body.get('lng')), _num(body.get('lat'))

    if address and (lng is None or lat is None):
        geo, err = await run_in_threadpool(map_common.geocode, address)
        if not geo:
            return JSONResponse({'ok': False, 'message': err}, status_code=400)
        lng, lat = geo['lng'], geo['lat']
    if not _valid_lnglat(lng, lat):
        return JSONResponse({'ok': False, 'message': '坐标不合法。'}, status_code=400)

    row = map_common.place_add(user, name, lng, lat, address=address, ...)
    return JSONResponse({'ok': True, 'place': row})
```

**示例：高德地图标记**

```js
const map = new AMap.Map('map', {
  zoom: 12,
  center: [120.15, 30.25],
  viewMode: '2D'
});

places.forEach(p => {
  const marker = new AMap.Marker({
    position: [p.lng, p.lat],
    title: p.name,
    map: map
  });
  marker.on('click', () => showPlaceInfo(p));
});

map.setFitView();
```

### 阶段 2：路线与通勤记录

**交付物**

- 从两个收藏地点或地图选点创建路线。
- 保存路线时调用高德路径规划，保存距离、计划耗时、折线、步骤。
- 路线详情显示折线和文字步骤。
- 每次通勤后手动记录实际耗时、日期、备注。
- 统计：平均实际耗时、最快、最慢、与计划差值。

**验收**

- 保存的路线折线与高德返回一致，不是直线拼接。
- 实际耗时只追加，不修改历史记录。
- 同一路线多次记录可正确统计。
- 路线规划结果按「起点 + 终点 + 方式」缓存，短时间内重复查看不重复扣配额。

**示例：保存路线**

```python
@router.post('/trip/api/routes')
async def route_add(request: Request) -> JSONResponse:
    body = await _body(request)
    user = _user(request)
    mode = _pick(body.get('mode'), tuple(MODES), 'driving')
    origin = _resolve_point(body.get('origin'))
    dest = _resolve_point(body.get('destination'))
    if not origin or not dest:
        return JSONResponse({'ok': False, 'message': '起点或终点不完整。'},
                            status_code=400)

    route, err = await run_in_threadpool(map_common.route, mode, origin, dest)
    if not route:
        return JSONResponse({'ok': False, 'message': err}, status_code=400)

    row = map_common.route_add(user, mode, origin, dest, route)
    return JSONResponse({'ok': True, 'route': row})
```

### 阶段 3：足迹 / 打卡

**交付物**

- 在当前位置或收藏地点一键打卡。
- 填写日期、备注、标签。
- 按月份 / 日期范围筛选。
- 地图显示打卡标记；可切换「标记 / 热力」两种视图。
- 统计：本月打卡数、去过的城市 / 区域、最常去的分类。

**验收**

- 打卡点坐标与所选地点一致。
- 删除打卡后地图和统计同步更新。
- 日期范围筛选正确。
- 不产生后台定位记录。

**示例：高德热力图（按需加载插件）**

```js
AMap.plugin(['AMap.HeatMap'], () => {
  const heatmap = new AMap.HeatMap(map, {
    radius: 25,
    opacity: [0, 0.8]
  });
  heatmap.setDataSet({
    data: checkins.map(c => ({ lng: c.lng, lat: c.lat, count: 1 })),
    max: 10
  });
});
```

### 阶段 4：整合与维护

**交付物**

- 四个 Tab 共用地图视野和筛选状态。
- 行程规划可以直接从「我的地点」选起点 / 终点。
- 地图总览：地点、路线、打卡统一展示，可按类型开关。
- 数据导出：全部地图数据导出 JSON；行程继续导出 Markdown。
- 配额状态卡：今天的 POI / 地理编码 / 路线调用次数。
- 手机端底部面板适配。

**验收**

- 手机浏览器无横向滚动，地图可正常拖动缩放。
- 导出文件可重新导入（至少地点和打卡）。
- 配额接近上限时有明确提示，不静默失败。

---

## 五、配额与成本

### 5.1 参考配额

| 能力 | 个人开发者参考额度 | 项目策略 |
|---|---|---|
| POI 搜索 | 官方文档约 100 次/天；控制台约 5000 次/月 | **最大瓶颈**：只在显式搜索时调用；结果缓存 24 小时；行程生成最多 2 次周边搜索 |
| 地理编码 / 逆编码 | 约 5000 次/天 | 地址解析结果缓存 30 天；固定地点只解析一次 |
| 驾车 / 公交 / 步行 / 骑行 | 各约 5000 次/天 | 路线缓存 6~24 小时；通勤路线每天最多刷新一次 |
| 天气 | 约 5000 次/天 | 缓存 1 小时 |
| 坐标转换 | 约 5000 次/天 | 只在浏览器 GPS 定位时调用；结果缓存 24 小时 |
| JS 地图加载 | 约 150 万次/月 | 懒加载，单页只初始化一次 |
| 输入提示 | 约 100 次/天 | **不使用**，改为显式搜索 |

> 以上为公开资料中的个人开发者口径，**最终以高德控制台「配额管理」页面为准**。超出免费额度可能产生费用，个人项目应设置硬上限。

### 5.2 配额保护

新增 `map_api_usage` 计数表（也可以复用 `usage_events`）：

```sql
CREATE TABLE IF NOT EXISTS map_api_usage(
    day     TEXT NOT NULL,
    service TEXT NOT NULL,   -- poi/geocode/regeo/route/weather
    count   INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY(day, service)
);
```

每次调用高德前检查当天计数；达到软上限（例如 POI 80 次）时拒绝并提示；达到硬上限时只返回缓存。计数只用于自用监控，不做复杂限流。

同时处理高德的 QPS 错误码，遇到限流最多重试一次，并退避。

### 5.3 成本结论

- 高德免费额度足够个人使用，前提是 **POI 搜索必须克制**。
- 服务器只增加 SQLite 数据，几乎无额外成本。
- 不引入付费地图、不引入云数据库、不引入地图瓦片托管。

---

## 六、隐私与安全

### 6.1 数据位置

- 所有地点、路线、打卡都存在自己的 `data/app.db`，不上传第三方。
- 浏览器定位只在用户点击时获取一次，不持续追踪。
- 不存照片、视频、录音。
- 提供删除和导出，用户可随时清空。

### 6.2 第三方请求

| 接收方 | 收到什么 | 说明 |
|---|---|---|
| 高德 | 地址、坐标、POI 关键词、路线起终点 | 地图功能必需 |
| 模型服务 | 行程规划的候选点名称、类型、评分、距离 | **不上传精确住址和坐标**；起点用「起点」代替 |

现有行程规划会把起点文字发给模型，升级时一并收紧：只发送「起点 / 目的地」的泛化描述和候选 POI 信息。

### 6.3 密钥

- `AMAP_WEB_KEY`：只在服务端，绝不下发浏览器。
- `AMAP_JS_KEY` + `AMAP_SECURITY_CODE`：浏览器可见，属于设计如此；必须在控制台配置域名白名单。
- 三个 Key 都只放 `.env` / 服务器环境变量，不提交仓库。
- 怀疑泄露时立即在控制台重置，并更新部署环境。

### 6.4 合规

- 仅个人非商业使用；不转售、不批量抓取、不绕过配额。
- 保留高德地图版权标识和 Logo。
- 不在高德禁止的场景下缓存或再分发地图数据。
- 坐标系统一 GCJ-02，不混用 WGS84 / BD-09。

---

## 七、维护建议

### 7.1 备份

- SQLite 使用 WAL 模式；备份时用 `sqlite3 data/app.db ".backup backup.db"`，不要直接复制正在写的文件。
- 建议每周备份一次，保留最近 4 份。
- 提供 JSON 导出作为第二层保险。

### 7.2 监控

- `/trip/api/map/status` 显示：Key 是否齐全、今日各服务调用次数、缓存命中情况。
- 日志不记录完整地址和坐标，只记录服务名、耗时、是否命中缓存。
- 配额达到 80% 时在页面提示一次，不重复打扰。

### 7.3 迭代边界

- 数据量超过 1 万个点再考虑空间索引或聚合。
- 需要多设备同步时，优先「导出 / 导入 JSON」或私有 WebDAV，不引入云数据库。
- 离线地图暂不做；如果以后要做，单独评估瓦片授权和存储成本。

---

## 八、风险与待确认

### 8.1 主要风险

| 风险 | 影响 | 应对 |
|---|---|---|
| POI 配额极低 | 周边搜索很快用完 | 显式搜索、缓存、每日硬上限 |
| WGS84 / GCJ-02 混用 | 定位偏移几十到几百米 | 统一用高德定位插件或坐标转换 |
| 单页 JS 膨胀 | 难维护、移动端卡顿 | 拆模块、地图单例、懒加载 |
| 路线快照与地点删除不一致 | 历史路线打不开 | 路线保存完整快照，不依赖地点表 |
| 服务器 Key 泄露 | 配额被盗刷 | 服务端保存、域名白名单、定期检查用量 |

### 8.2 待确认（不阻塞开工，先按默认做）

1. **通勤记录方式**：默认手动填写实际耗时，页面可选「出发 / 到达」计时；不做后台定位。
2. **足迹是否要照片**：默认不要，遵守服务器不存媒体的约束。
3. **是否需要手机端优先**：默认响应式，桌面和手机都可用。
4. **是否导入旧行程**：默认不导入，旧行程继续在「行程规划」历史里查看。
5. **是否需要多设备同步**：默认不做，先保证单机数据可控。

---

## 九、参考

- 高德开放平台：企业认证与个人认证开发者区别  
  https://developer.amap.com/faq/account/certification/39670
- 高德 Web 服务流量限制说明（第三方镜像）  
  https://amap.apifox.cn/doc-541078
- 高德开放平台控制台（配额以这里为准）  
  https://console.amap.com/
- 高德 JS API 2.0 文档  
  https://lbs.amap.com/api/javascript-api-v2/summary
- 高德 Web 服务 API 文档  
  https://lbs.amap.com/api/webservice/summary

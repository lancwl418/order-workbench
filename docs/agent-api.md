# Order Workbench 对外 API 文档（Agent 只读 API）

> 使用对象：headless bot / AI agent（如 Grok 推单 agent）。
> 本文档不含任何密钥。token 由老板单独提供。
> 配套业务手册：`docs/push-agent-handbook.md`（推单流程、供应商规则都在那边，本文只讲 HTTP 接口）。

---

## 1. 基本信息

| 项目 | 值 |
|---|---|
| Base URL | `https://order-workbench.onrender.com` |
| 鉴权 | 请求头 `Authorization: Bearer <AGENT_API_TOKEN>` |
| 格式 | 全部 JSON，UTF-8 |
| 权限 | **只读**。token 只开放 GET 接口；所有写操作（下单、推送、改状态）都需要浏览器登录态，token 调用会返回 401 |

鉴权失败统一返回：

```json
// HTTP 401
{ "error": "Unauthorized" }
```

curl 示例：

```bash
curl -s https://order-workbench.onrender.com/api/agent/overview \
  -H "Authorization: Bearer $AGENT_API_TOKEN"
```

token 可用的接口一共四个：

| 接口 | 用途 |
|---|---|
| `GET /api/agent/overview` | 一次拿全貌：两类目白板统计 + 全部待处理订单 + 异常计数。**每日巡查从这里开始** |
| `GET /api/agent/factory-status` | **工厂侧实时状态**（服务器代持工厂密钥直连 FP/Riin，含原始完整字段） |
| `GET /api/blanks-orders` | 白板明细（分页、搜索、按状态筛选），含工厂侧状态/运单/面单（缓存值） |
| `GET /api/exceptions` | 异常列表（物流停滞、生产延迟等） |

---

## 2. `GET /api/agent/overview`

无参数。返回 blanks（坯衣）和 printed apparel（印花成衣）两个类目的快照。

```json
{
  "generatedAt": "2026-12-09T03:00:00.000Z",
  "blanks":         { "summary": {...}, "actionable": [...], "actionableTruncated": false },
  "printedApparel": { "summary": {...}, "actionable": [...], "actionableTruncated": false },
  "openExceptions": {
    "total": 3,
    "byType": [ { "type": "LONG_TRANSIT", "severity": "MEDIUM", "count": 2 } ]
  }
}
```

### summary（与白板页面同口径，已归档订单不计）

| 字段 | 含义 |
|---|---|
| `total` | 此类目未归档订单总数 |
| `unpushed` | 一条 push 记录都没有（完全没下单） |
| `placed` | 有"已下单未推送"的 push（`pushedAt` 为空，工厂还没收到） |
| `pushed` | 有已推到工厂的 push |
| `partial` | 有 push 但部分订单行没被任何 push 覆盖（部分未下单） |
| `rejected` | 有被工厂反审退回的 push（`orderStatus = 3`） |

### actionable（需要处理的订单，最多 100 条，按下单时间升序）

每条订单：

```json
{
  "id": "cmxxxx",
  "shopifyOrderNumber": "#6069",
  "customerName": "Jane Doe",
  "shopifyCreatedAt": "2026-12-07T18:22:00.000Z",
  "internalStatus": "PROCESSING",
  "flags": ["rejected", "partial"],
  "orderItems": [
    {
      "id": "item-id",
      "sku": "6030-Black-L",
      "title": "Heavyweight Tee",
      "variantTitle": "Black / L",
      "quantity": 2,
      "vendor": "Digiprint",
      "supplierOrderNo": "#6069-xinfeiyang",
      "supplierPushedAt": "2026-12-09T00:07:00.000Z"
    }
  ],
  "supplierPushes": [
    {
      "id": "push-id",
      "itemIds": ["item-id"],
      "platformOid": "#6069-xinfeiyang",
      "placedAt": "2026-12-09T00:05:00.000Z",
      "pushedAt": "2026-12-09T00:07:00.000Z",
      "orderStatus": 5,
      "orderStatusStr": "生产中",
      "rejectionStatus": null,
      "lastError": null,
      "trackingNumber": "9234690371836103736227",
      "supplier": { "key": "xinfeiyang", "name": "心飞扬", "adapterType": "fp" }
    }
  ]
}
```

`flags` 取值（可叠加）：

| flag | 含义 |
|---|---|
| `unpushed` | 整单没有任何 push |
| `placed_not_pushed` | 存在已下单未推送的 push |
| `rejected` | 存在被工厂反审的 push —— **失败/缺 SKU 的原因看对应 push 的 `lastError` / `orderStatusStr`** |
| `partial` | 有订单行没被任何 push 覆盖 |

`actionableTruncated: true` 表示待处理超过 100 条被截断，用 `/api/blanks-orders` 分页取全量。

---

## 2.5 `GET /api/agent/factory-status` —— 工厂实时状态

**实时**直连工厂查询（FP `listOrderInfo` / Riin `queryOrderStatus`+`queryOrderDelivery`），工厂密钥由服务器代持，调用方只需 AGENT_API_TOKEN。只读：不回写数据库缓存。

### Query 参数（都可选）

| 参数 | 示例 | 说明 |
|---|---|---|
| `orders` | `orders=6069,6084` | Shopify 订单号，逗号分隔，`#` 可省。返回该订单**所有** push（拆厂的会有多条） |
| `platformOids` | `platformOids=#6069-jjspromo` | 厂侧单号精确查 |
| （都不传） | — | 返回所有"仍在流转"的 push（状态未知或非终态），按下单时间倒序，上限 100 条 |

```bash
# 查两个订单在所有工厂的实时状态
curl -s "https://order-workbench.onrender.com/api/agent/factory-status?orders=6069,6084" \
  -H "Authorization: Bearer $AGENT_API_TOKEN"

# 日常巡查：所有在途订单一把抓
curl -s "https://order-workbench.onrender.com/api/agent/factory-status" \
  -H "Authorization: Bearer $AGENT_API_TOKEN"
```

### 返回

```json
{
  "generatedAt": "2026-12-09T18:34:51.775Z",
  "count": 3,
  "truncated": false,
  "results": [
    {
      "platformOid": "#6069-jjspromo",
      "orderNumber": "#6069",
      "supplier": { "key": "jjspromo", "name": "JJSPROMO", "adapterType": "riin" },
      "placedAt": "2026-12-09T00:07:20.509Z",
      "pushedAt": "2026-12-09T00:07:20.507Z",
      "cached": {
        "orderStatus": 3, "orderStatusStr": "反审回电商",
        "statusSyncedAt": "2026-12-09T18:33:34.845Z", "trackingNumber": null
      },
      "live": {
        "orderStatus": 3,
        "orderStatusStr": "反审回电商",
        "trackingNumber": null,
        "carrier": null,
        "waybillUrl": null,
        "shippedAt": null,
        "raw": { "status": { "...": "工厂原始返回" }, "delivery": null }
      }
    }
  ],
  "errors": []
}
```

字段说明：

| 字段 | 含义 |
|---|---|
| `cached` | 数据库里的缓存状态（定时同步的结果），对照用 |
| `live` | **本次实时查到的**。`orderStatus` 是统一码（§5），`carrier`/`waybillUrl`/`shippedAt` 是工厂侧物流信息 |
| `live.raw` | 工厂原始完整返回，字段因厂而异：FP 有 `orderStatus`(原始码如 300)、`orderStatusTag`、`scheduleTime`(排产)、`pushTime`、`delayFlag`、`trackingNumberPath`(面单PDF)；Riin 有 `childOrderStatus[]`（**逐商品**发货状态）、`reason`、`express`、`waybillDataPath` |
| `live = null` | 该 push 所属工厂查询失败，原因看顶层 `errors` |
| `live.orderStatusStr = "FP建单失败: ..."` | FP 异步建单失败的单（工厂系统里根本没建起来），原因在后面 |
| `errors[]` | 按工厂维度的查询失败：`{ supplier, error }` |

注意：每次调用都是真实打到工厂 API，**不要高频轮询**（巡查一天几次没问题）。只看概况用 `/api/agent/overview` 的缓存值就够了。

---

## 3. `GET /api/blanks-orders`

白板明细，带分页。**工厂侧状态、运单号、面单 PDF 都在这个接口的 `supplierPushes` 里。**

### Query 参数

| 参数 | 取值 | 默认 | 说明 |
|---|---|---|---|
| `type` | `other` \| `printed_apparel` | `other` | `other`=坯衣，`printed_apparel`=印花成衣 |
| `filter` | `all` \| `unpushed` \| `placed` \| `pushed` \| `partial` \| `rejected` \| `archived` | `all` | 含义同 summary；`archived`=已归档 |
| `q` | 字符串 | — | 按订单号模糊搜索（如 `6069`） |
| `page` | ≥1 | 1 | |
| `pageSize` | 1–100 | 25 | |

```bash
curl -s "https://order-workbench.onrender.com/api/blanks-orders?type=other&filter=rejected" \
  -H "Authorization: Bearer $AGENT_API_TOKEN"
```

### 返回

```json
{
  "orders": [ ... ],
  "page": 1,
  "pageSize": 25,
  "total": 42,
  "summary": { "total": 42, "unpushed": 3, "placed": 1, "pushed": 36, "partial": 2, "rejected": 1 },
  "rejectedSummary": { "pending": 1, "handling": 0, "resolved": 5 }
}
```

每条 order 比 overview 更全，`supplierPushes` 含完整工厂侧字段：

| 字段 | 含义 |
|---|---|
| `platformOid` | 我们生成的厂侧单号（`#5922-xinfeiyang`，重下加 `-1/-2`） |
| `itemIds` | 这次 push 覆盖哪些订单行 |
| `placedAt` / `pushedAt` | 下单时间 / 推送到工厂时间。**`pushedAt` 为空 = 已下单未推送** |
| `orderStatus` | 统一状态码（见 §5） |
| `orderStatusStr` | 状态中文。FP 的原始状态码保留在括号里，如 `物流匹配中(FP:130)`、`FP建单失败: ...` |
| `statusSyncedAt` | 这条状态最后一次与工厂同步的时间 —— **判断新鲜度看这里** |
| `trackingNumber` / `carrier` | 工厂侧运单号 / 物流商（USPS、GOFO…） |
| `waybillUrl` | 面单 PDF 直链 |
| `shippedAt` | 工厂实际发货时间 |
| `rejectionStatus` | 反审处理进度：`pending` / `handling` / `resolved`（空=未标记） |
| `lastError` | 最近一次下单/推送失败原因（缺 SKU 信息在这里） |
| `supplier` | `{ key, name, adapterType, consoleUrl }`，consoleUrl 是工厂后台地址 |

order 上还有 `shipments[]`（我们自己出的面单，OMS/手动），与工厂面单是两回事。

---

## 4. `GET /api/exceptions`

### Query 参数

| 参数 | 取值 | 默认 |
|---|---|---|
| `status` | `OPEN` \| `INVESTIGATING` \| `RESOLVED` \| `AUTO_RESOLVED` | 不传 = OPEN+INVESTIGATING |
| `type` | `NO_MOVEMENT_AFTER_LABEL` \| `LONG_TRANSIT` \| `DELIVERY_FAILURE` \| `PRODUCTION_DELAY` | — |
| `severity` | `HIGH` \| `MEDIUM` \| `LOW` | — |
| `category` | `shipment`（前三种物流类）\| `processing`（生产延迟） | — |
| `orderId` | 内部订单 id | — |
| `page` / `limit` | ≥1 / 1–100 | 1 / 25 |

参数不合法返回 400 + zod 错误详情。

### 返回

```json
{
  "data": [
    {
      "id": "exc-id",
      "type": "LONG_TRANSIT",
      "severity": "MEDIUM",
      "status": "OPEN",
      "detectedAt": "2026-12-08T02:00:00.000Z",
      "order": { "shopifyOrderNumber": "#5932", "customerName": "...", "trackingNumber": "...", "totalPrice": "45.00" },
      "shipment": { "trackingNumber": "...", "carrier": "USPS", "status": "IN_TRANSIT", "shippedAt": "..." },
      "response": { "responseType": "...", "needByDate": "...", "comments": "...", "respondedAt": "..." }
    }
  ],
  "pagination": { "page": 1, "limit": 25, "total": 3, "totalPages": 1 }
}
```

---

## 5. 状态码对照表

### 统一状态码（`supplierPushes.orderStatus`，riin 口径，FP 已归一化）

| 码 | 含义 | 备注 |
|---|---|---|
| 1 | 店铺审核中 | 刚下单 / FP 待处理(100)或物流匹配中(130) |
| 2 | 店铺推送中 | FP 待推送(150) |
| **3** | **反审回电商** | **被工厂退回，需要人处理**（= rejected） |
| 4 | 工厂审核 | FP 待确认(250) |
| 5 | 生产中 | FP 300 |
| 12 | 已发货 | 终态；运单/发货时间在此之后可用 |
| 13 | 已关闭 | 终态；`FP建单失败` 也归这里 |
| 14 | 退款中 | |
| 15 | 已退款 | 终态 |

终态（12/13/15）之后系统停止同步该 push。FP 原始状态码看 `orderStatusStr` 括号内容。

### 异常严重度

`HIGH` 需要当天处理，`MEDIUM` 关注，`LOW` 记录即可。

---

## 6. 状态新鲜度

`/api/agent/overview` 和 `/api/blanks-orders` 里的 `orderStatus` / `trackingNumber` 等工厂侧字段来自后台定时同步（Render Cron 调 `syncSupplierStatuses()` 回写数据库），**不是实时值**，新鲜度看每条 push 的 `statusSyncedAt`（终态 push 不再同步）。

**需要实时值时用 `GET /api/agent/factory-status`（§2.5），它直连工厂。**

---

## 7. 这个 API 不能做什么

- ❌ 下单 / 推送 / 改反审状态 / 归档 —— 全部要登录态。bot 要执行推送走本地脚本（手册 §3A），或整理清单报老板。
- ❌ Shopify 数据修改。
- ❌ 回写状态缓存 —— `factory-status` 只查不写，数据库缓存仍由定时同步维护。

## 8. 建议巡查流程

1. `GET /api/agent/overview` —— 看两个类目的 `summary` 和 `actionable`；
2. 有 `rejected` → 读对应 push 的 `lastError` / `orderStatusStr`，整理原因（缺 SKU？地址问题？）；
3. 对可疑/关键订单 `GET /api/agent/factory-status?orders=...` —— 拿工厂实时状态和原始字段（反审原因、排产时间、逐商品状态）；
4. 有 `unpushed` / `placed_not_pushed` / `partial` → 按手册规则判断能不能推，能推的走本地脚本，不能推的列清单；
5. `GET /api/exceptions`（默认 OPEN+INVESTIGATING）—— HIGH 的单独点名；
6. 汇总向老板汇报。

# 如何获取权威高精度光污染栅格数据（GeoTIFF）

为了让后端的 `/api/sqm` 接口真正运作，您需要下载真实的卫星光谱亮度或全球光害地图数据。

推荐您下载 **《新世界人工亮度星空图集》(The New World Atlas of Artificial Night Sky Brightness, 2016)** 的高精度 GeoTIFF 原始文件。由于原文件高达数百兆至 2GB，需要您手动操作。

### 第一步：下载数据

1. 请访问开放地理数据公开网站，例如：
   - [GFZ Data Services (德国地球科学研究中心)](https://dataservices.gfz-potsdam.de/pik/showshort.php?id=escidoc:1541893)
   - [Radiance Light Trends 开放源](https://lighttrends.lightpollutionmap.info/)
2. 在该项目资源中，寻找并下载名为 `World_Atlas_2015.tif` 或包含中国区域范围内的高精度 `.tif`（GeoTIFF）文件。

### 第二步：放置文件

1. 将下载下来的大文件 `.tif` 重命名为 `light_pollution.tif`。
2. 将其放置在这个 `backend/data/` 目录下。路径结构应当为：
   `/mnt/D/personal/starmap/backend/data/light_pollution.tif`

### 第三步：启动您的 SQM 解析服务器

当 TIF 文件就位后：

```bash
cd /mnt/D/personal/starmap/backend
npm install
npm start
```

服务器会解析高达数十亿像素的网格图像，并在 `http://localhost:3001/api/sqm?lat=xxx&lng=yyy` 为您的前端提供任何一个经纬度到 SQM 值的权威转换。

_提示：`server.js` 内部包含了如何依据亮度值推算准确 SQM 值的基础算法。您可以根据拿到的具体数据单位（如 mcd/m²）在代码中微调缩放系数。_

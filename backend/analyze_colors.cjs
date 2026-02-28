const fs = require('fs');
const { PNG } = require('pngjs');

fs.createReadStream('data/Asia2024.png')
  .pipe(new PNG())
  .on('parsed', function () {
    const colorCounts = new Map();

    for (let y = 0; y < this.height; y += 5) {
      for (let x = 0; x < this.width; x += 5) {
        const idx = (this.width * y + x) << 2;
        const r = this.data[idx];
        const g = this.data[idx + 1];
        const b = this.data[idx + 2];
        const a = this.data[idx + 3];

        if (a === 0) continue; // transparent

        const key = `${r},${g},${b}`;
        colorCounts.set(key, (colorCounts.get(key) || 0) + 1);
      }
    }

    const sortedColors = Array.from(colorCounts.entries())
      .sort((a, b) => b[1] - a[1])
      .slice(0, 30);

    console.log('Top colors in Asia2024.png:');
    sortedColors.forEach(([color, count]) => {
      console.log(`RGB(${color}): ${count} pixels`);
    });
  })
  .on('error', (err) => {
    console.error('Error parsing PNG:', err);
  });

const fs = require('fs');
const file = process.argv[2];
const start = Number(process.argv[3] || 1);
const end = Number(process.argv[4] || 80);
const lines = fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n').split('\n');
for (let i = start; i <= Math.min(end, lines.length); i += 1) {
  console.log(String(i).padStart(5, ' ') + ' | ' + lines[i - 1]);
}

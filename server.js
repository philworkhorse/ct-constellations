const express = require('express');
const path = require('path');

const app = express();
const PORT = process.env.PORT || 3000;

app.use(express.static(path.join(__dirname, 'public')));

app.get('/api/data', (req, res) => {
  try {
    const data = require('./public/data.json');
    res.json(data);
  } catch (e) {
    res.status(500).json({ error: 'Data not available' });
  }
});

app.listen(PORT, () => {
  console.log(`CT Constellations running on port ${PORT}`);
});

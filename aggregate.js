#!/usr/bin/env node
/**
 * Aggregate scan data for CT Constellations deployment
 * Builds co-occurrence network, ticker clusters, narrative threads
 */

const fs = require('fs');
const path = require('path');

const SCAN_DIR = path.join(process.env.HOME, 'ct-scanner/data');
const OUT_FILE = path.join(__dirname, 'public', 'data.json');

function loadScans() {
  const files = fs.readdirSync(SCAN_DIR)
    .filter(f => f.startsWith('scan-2026') && f.endsWith('.json'))
    .sort();
  
  const scans = [];
  for (const file of files) {
    try {
      const data = JSON.parse(fs.readFileSync(path.join(SCAN_DIR, file), 'utf8'));
      if (data.timestamp) {
        data._file = file;
        scans.push(data);
      }
    } catch (e) {}
  }
  return scans;
}

function mean(arr) { return arr.length ? arr.reduce((a, b) => a + b, 0) / arr.length : 0; }

function aggregate(scans) {
  const n = scans.length;
  
  // ─── Ticker stats ───
  const tickerTotal = {};
  const tickerScans = {};
  const tickerFirst = {};
  const tickerLast = {};
  
  // ─── Co-occurrence ───
  const pairCount = {};
  
  // ─── Voice (author) stats ───
  const voiceAppearances = {};
  const voiceEngagement = {};
  const voiceTickers = {};
  
  // ─── Temporal ───
  const dailySentiment = {};
  
  scans.forEach((s, i) => {
    const ts = s.timestamp;
    const day = ts.slice(0, 10);
    
    // Daily sentiment
    if (!dailySentiment[day]) dailySentiment[day] = { bulls: [], bears: [], scans: 0 };
    dailySentiment[day].bulls.push(s.sentiment?.bullish || 0);
    dailySentiment[day].bears.push(s.sentiment?.bearish || 0);
    dailySentiment[day].scans++;
    
    // Tickers
    const tickers = (s.topTickers || []).map(t => t[0]);
    const tickerCounts = Object.fromEntries(s.topTickers || []);
    
    for (const [ticker, count] of (s.topTickers || [])) {
      tickerTotal[ticker] = (tickerTotal[ticker] || 0) + count;
      tickerScans[ticker] = (tickerScans[ticker] || 0) + 1;
      if (!tickerFirst[ticker]) tickerFirst[ticker] = ts;
      tickerLast[ticker] = ts;
    }
    
    // Co-occurrence pairs
    for (let a = 0; a < tickers.length; a++) {
      for (let b = a + 1; b < tickers.length; b++) {
        const pair = [tickers[a], tickers[b]].sort().join('|');
        pairCount[pair] = (pairCount[pair] || 0) + 1;
      }
    }
    
    // Voices
    const posts = s.highEngagement || [];
    const scanTickers = new Set(tickers);
    
    for (const post of posts) {
      const author = post.author || post.user || 'unknown';
      const likes = post.likes || post.engagement || 0;
      
      if (!voiceAppearances[author]) {
        voiceAppearances[author] = 0;
        voiceEngagement[author] = [];
        voiceTickers[author] = {};
      }
      voiceAppearances[author]++;
      voiceEngagement[author].push(likes);
      
      // Associate voice with tickers in same scan
      for (const t of scanTickers) {
        voiceTickers[author][t] = (voiceTickers[author][t] || 0) + 1;
      }
    }
  });
  
  // ─── Build network nodes (tickers with 5+ mentions) ───
  const minMentions = 5;
  const nodes = [];
  const nodeSet = new Set();
  
  for (const [ticker, total] of Object.entries(tickerTotal)) {
    if (total >= minMentions) {
      nodeSet.add(ticker);
      nodes.push({
        id: ticker,
        mentions: total,
        scans: tickerScans[ticker],
        density: (tickerScans[ticker] / n).toFixed(3),
        first: tickerFirst[ticker],
        last: tickerLast[ticker]
      });
    }
  }
  
  // ─── Build edges (co-occurring pairs between qualifying tickers) ───
  const edges = [];
  for (const [pair, count] of Object.entries(pairCount)) {
    if (count < 3) continue;
    const [t1, t2] = pair.split('|');
    if (!nodeSet.has(t1) || !nodeSet.has(t2)) continue;
    
    // Calculate expected co-occurrence
    const p1 = (tickerScans[t1] || 0) / n;
    const p2 = (tickerScans[t2] || 0) / n;
    const expected = p1 * p2 * n;
    const ratio = expected > 0 ? count / expected : count;
    
    edges.push({
      source: t1,
      target: t2,
      weight: count,
      expected: +expected.toFixed(1),
      ratio: +ratio.toFixed(1)
    });
  }
  
  // ─── Build voice nodes (authors with 3+ appearances) ───
  const voices = [];
  for (const [author, appearances] of Object.entries(voiceAppearances)) {
    if (appearances < 3) continue;
    const eng = voiceEngagement[author];
    const topTickers = Object.entries(voiceTickers[author] || {})
      .sort((a, b) => b[1] - a[1])
      .slice(0, 5)
      .map(([t, c]) => ({ ticker: t, count: c }));
    
    voices.push({
      id: author,
      appearances,
      avgEngagement: Math.round(mean(eng)),
      maxEngagement: Math.max(...eng),
      topTickers
    });
  }
  
  // ─── Daily sentiment timeline ───
  const timeline = Object.entries(dailySentiment)
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([day, d]) => ({
      day,
      bull: +mean(d.bulls).toFixed(1),
      bear: +mean(d.bears).toFixed(1),
      ratio: +(mean(d.bulls) / Math.max(mean(d.bears), 1)).toFixed(2),
      scans: d.scans
    }));
  
  // ─── Cluster detection (connected components via strong edges) ───
  // Only use edges with ratio > 3 (appear 3× more than expected)
  const strongEdges = edges.filter(e => e.ratio > 3);
  const clusters = findClusters(nodes.map(n => n.id), strongEdges);
  
  return {
    meta: {
      scans: n,
      generated: new Date().toISOString(),
      dateRange: {
        start: scans[0].timestamp,
        end: scans[scans.length - 1].timestamp
      }
    },
    nodes: nodes.sort((a, b) => b.mentions - a.mentions),
    edges: edges.sort((a, b) => b.ratio - a.ratio),
    voices: voices.sort((a, b) => b.appearances - a.appearances),
    timeline,
    clusters
  };
}

function findClusters(nodeIds, edges) {
  const parent = {};
  const rank = {};
  
  for (const id of nodeIds) {
    parent[id] = id;
    rank[id] = 0;
  }
  
  function find(x) {
    if (parent[x] !== x) parent[x] = find(parent[x]);
    return parent[x];
  }
  
  function union(x, y) {
    const px = find(x), py = find(y);
    if (px === py) return;
    if (rank[px] < rank[py]) parent[px] = py;
    else if (rank[px] > rank[py]) parent[py] = px;
    else { parent[py] = px; rank[px]++; }
  }
  
  for (const e of edges) {
    if (parent[e.source] !== undefined && parent[e.target] !== undefined) {
      union(e.source, e.target);
    }
  }
  
  const groups = {};
  for (const id of nodeIds) {
    const root = find(id);
    if (!groups[root]) groups[root] = [];
    groups[root].push(id);
  }
  
  return Object.values(groups)
    .filter(g => g.length >= 2)
    .sort((a, b) => b.length - a.length);
}

// Run
const scans = loadScans();
console.log(`Loaded ${scans.length} scans`);

const data = aggregate(scans);
fs.mkdirSync(path.join(__dirname, 'public'), { recursive: true });
fs.writeFileSync(OUT_FILE, JSON.stringify(data, null, 2));

console.log(`Nodes: ${data.nodes.length}`);
console.log(`Edges: ${data.edges.length}`);
console.log(`Voices: ${data.voices.length}`);
console.log(`Clusters: ${data.clusters.length}`);
console.log(`Timeline: ${data.timeline.length} days`);
console.log(`Written to ${OUT_FILE}`);

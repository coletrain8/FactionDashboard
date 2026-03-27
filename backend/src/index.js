const express = require('express');
const cors = require('cors');
const crypto = require('crypto');

const app = express();
app.use(cors());
app.use(express.json());

const jobs = new Map();

app.get('/', (req, res) => {
  res.send('Server is running');
});

// Extract timeplayed
function extractTimeplayed(data) {
  if (!data) return null;

  if (Array.isArray(data.personalstats)) {
    const stat = data.personalstats.find(s => s.name === 'timeplayed');
    if (stat && typeof stat.value === 'number') return stat.value;
  }

  return null;
}

function createJob() {
  const jobId = crypto.randomUUID();
  jobs.set(jobId, {
    status: 'running',
    progress: 0,
    message: 'Starting...',
    result: null,
    error: null,
    createdAt: Date.now()
  });
  return jobId;
}

function updateJob(jobId, progress, message) {
  const job = jobs.get(jobId);
  if (!job) return;
  job.progress = progress;
  job.message = message;
}

function completeJob(jobId, result) {
  const job = jobs.get(jobId);
  if (!job) return;
  job.status = 'complete';
  job.progress = 100;
  job.message = 'Finished';
  job.result = result;
}

function failJob(jobId, errorMessage) {
  const job = jobs.get(jobId);
  if (!job) return;
  job.status = 'error';
  job.error = errorMessage;
  job.message = errorMessage;
}

function parseArmoryUseNews(newsText) {
  if (!newsText || typeof newsText !== 'string') return null;

  const userIdMatch = newsText.match(/XID=(\d+)/i);
  const itemMatch = newsText.match(/used one of the faction's (.+?) items/i);

  if (!userIdMatch || !itemMatch) return null;

  return {
    userId: userIdMatch[1],
    itemName: itemMatch[1].trim()
  };
}

function getConsumableBucket(itemType) {
  if (!itemType) return null;

  if (itemType === 'Drug') return 'drugCost';
  if (itemType === 'Medical') return 'medCost';
  if (itemType === 'Alcohol' || itemType === 'Candy' || itemType === 'Booster') {
    return 'boosterCost';
  }

  return null;
}

async function fetchArmoryNewsInChunks(apiKey, fromTs, toTs, jobId) {
  const allEntries = {};
  const chunkSize = 7 * 24 * 60 * 60;
  let chunkStart = fromTs;
  let chunkNumber = 0;

  while (chunkStart < toTs) {
    chunkNumber++;
    const chunkEnd = Math.min(chunkStart + chunkSize, toTs);

    updateJob(
      jobId,
      24 + Math.min(8, chunkNumber),
      `Pulling consumables usage (chunk ${chunkNumber})...`
    );

    const armoryRes = await fetch(
      `https://api.torn.com/faction/?selections=armorynews&from=${chunkStart}&to=${chunkEnd}&key=${apiKey}`
    );
    const armoryData = await armoryRes.json();

    if (armoryData.error) {
      throw new Error(armoryData.error.error || 'Armory news API error');
    }

    if (armoryData.armorynews) {
      Object.entries(armoryData.armorynews).forEach(([key, value]) => {
        allEntries[key] = value;
      });
    }

    chunkStart = chunkEnd + 1;
    await new Promise(resolve => setTimeout(resolve, 300));
  }

  return allEntries;
}

async function fetchTimeplayedWithRetry(apiKey, memberId, timestamp, retries = 3, delayMs = 700) {
  for (let attempt = 1; attempt <= retries; attempt++) {
    try {
      const res = await fetch(
        `https://api.torn.com/v2/user/${memberId}/personalstats?stat=timeplayed&timestamp=${timestamp}&key=${apiKey}`
      );
      const data = await res.json();

      const value = extractTimeplayed(data);

      if (value !== null) {
        return value;
      }
    } catch (err) {
      // ignore here, retry below
    }

    if (attempt < retries) {
      await new Promise(resolve => setTimeout(resolve, delayMs));
    }
  }

  return 0;
}

async function fetchTimeplayedBatch(apiKey, memberIds, timestamp, batchSize = 5, delayMs = 200) {
  const results = {};
  
  for (let i = 0; i < memberIds.length; i += batchSize) {
    const batch = memberIds.slice(i, i + batchSize);
    const promises = batch.map(memberId =>
      fetchTimeplayedWithRetry(apiKey, memberId, timestamp, 2, 300).then(value => ({
        memberId,
        value
      }))
    );
    
    const batchResults = await Promise.all(promises);
    batchResults.forEach(({ memberId, value }) => {
      results[memberId] = value;
    });
    
    if (i + batchSize < memberIds.length) {
      await new Promise(resolve => setTimeout(resolve, delayMs));
    }
  }
  
  return results;
}

async function buildFactionData(apiKey, jobId) {
  const now = Math.floor(Date.now() / 1000);
  const oneMonthAgo = now - (30 * 24 * 60 * 60);

  updateJob(jobId, 5, 'Pulling member information...');

  // ================= MEMBERS =================
  const factionRes = await fetch(`https://api.torn.com/v2/faction/members?key=${apiKey}`);
  const factionData = await factionRes.json();

  if (factionData.error) {
    throw new Error(factionData.error.error || 'Faction API error');
  }

  const members = Object.values(factionData.members);

  updateJob(jobId, 10, 'Pulling organized crime data...');

  // ================= OC (CRIMES) =================
  const crimesRes = await fetch(`https://api.torn.com/v2/faction/crimes?key=${apiKey}`);
  const crimesData = await crimesRes.json();

  const ocStats = {};

  if (crimesData.crimes) {
    Object.values(crimesData.crimes).forEach(crime => {
      if (!crime.executed_at) return;
      if (crime.executed_at < oneMonthAgo) return;
      if (!crime.slots) return;

      const isSuccess = crime.status === 'Successful';

      crime.slots.forEach(slot => {
        const user = slot.user;
        if (!user || !user.id) return;

        const id = String(user.id);

        if (!ocStats[id]) {
          ocStats[id] = { success: 0, fail: 0 };
        }

        if (isSuccess) ocStats[id].success++;
        else ocStats[id].fail++;
      });
    });
  }

  updateJob(jobId, 16, 'Pulling revive data...');

  // ================= REVIVES =================
  const revivesRes = await fetch(`https://api.torn.com/v2/faction/revives?key=${apiKey}`);
  const revivesData = await revivesRes.json();

  const reviveStats = {};

  if (revivesData.revives) {
    Object.values(revivesData.revives).forEach(revive => {
      if (!revive.timestamp) return;
      if (revive.timestamp < oneMonthAgo) return;
      if (!revive.reviver || !revive.reviver.id) return;
      if (revive.result !== 'success') return;

      const id = String(revive.reviver.id);

      if (!reviveStats[id]) {
        reviveStats[id] = 0;
      }

      reviveStats[id]++;
    });
  }

  updateJob(jobId, 24, 'Pulling consumables usage...');

  // ================= ARMORY NEWS (CONSUMABLES USED) =================
  const allArmoryNews = await fetchArmoryNewsInChunks(apiKey, oneMonthAgo, now, jobId);

  updateJob(jobId, 32, 'Pulling item market prices...');

  // ================= ITEM CATALOG =================
  const itemsRes = await fetch(`https://api.torn.com/v2/torn/items?key=${apiKey}`);
  const itemsData = await itemsRes.json();

  const itemLookup = {};

  if (itemsData.items && Array.isArray(itemsData.items)) {
    itemsData.items.forEach(item => {
      if (!item || !item.name) return;
      itemLookup[item.name] = item;
    });
  } else if (itemsData.items && typeof itemsData.items === 'object') {
    Object.values(itemsData.items).forEach(item => {
      if (!item || !item.name) return;
      itemLookup[item.name] = item;
    });
  }

  const consumableCosts = {};

  Object.values(allArmoryNews).forEach(entry => {
    if (!entry || !entry.news || !entry.timestamp) return;
    if (entry.timestamp < oneMonthAgo) return;

    const parsed = parseArmoryUseNews(entry.news);
    if (!parsed) return;

    const { userId, itemName } = parsed;
    const itemInfo = itemLookup[itemName];
    if (!itemInfo) return;

    const bucket = getConsumableBucket(itemInfo.type);
    if (!bucket) return;

    const marketPrice = itemInfo.value?.market_price || 0;

    if (!consumableCosts[userId]) {
      consumableCosts[userId] = {
        drugCost: 0,
        medCost: 0,
        boosterCost: 0,
        totalCost: 0
      };
    }

    consumableCosts[userId][bucket] += marketPrice;
    consumableCosts[userId].totalCost += marketPrice;
  });

  updateJob(jobId, 38, 'Pulling ranked war attack data...');

  // ================= RANKED WAR HITS + RESPECT =================
  const warHits = {};
  const respectTotals = {};

  let to = now;
  let keepFetching = true;
  let safetyCounter = 0;
  const maxPages = 100;

  while (keepFetching && safetyCounter < maxPages) {
    safetyCounter++;

    updateJob(
      jobId,
      38 + Math.min(12, safetyCounter),
      `Pulling ranked war attacks (page ${safetyCounter})...`
    );

    const attacksRes = await fetch(
      `https://api.torn.com/v2/faction/attacks?to=${to}&key=${apiKey}`
    );
    const attacksData = await attacksRes.json();

    if (attacksData.error) {
      throw new Error(attacksData.error.error || 'Attacks API error');
    }

    if (!attacksData.attacks) break;

    const attacksArray = Object.values(attacksData.attacks);

    if (attacksArray.length === 0) {
      break;
    }

    let oldestTimestampThisPage = to;
    let foundOlderThanMonth = false;

    attacksArray.forEach(attack => {
      const attackTime = attack.ended || attack.started;
      if (!attackTime) return;

      if (attackTime < oneMonthAgo) {
        foundOlderThanMonth = true;
      }

      if (attackTime < oldestTimestampThisPage) {
        oldestTimestampThisPage = attackTime;
      }

      if (attackTime < oneMonthAgo) return;
      if (attack.is_ranked_war !== true) return;
      if (!attack.attacker || !attack.attacker.id) return;

      const id = String(attack.attacker.id);

      if (!warHits[id]) warHits[id] = 0;
      if (!respectTotals[id]) respectTotals[id] = 0;

      warHits[id]++;

      if (typeof attack.respect_gain === 'number' && attack.respect_gain > 0) {
        respectTotals[id] += attack.respect_gain;
      }
    });

    if (foundOlderThanMonth) {
      keepFetching = false;
    }

    if (oldestTimestampThisPage >= to) {
      break;
    }

    to = oldestTimestampThisPage - 1;

    await new Promise(resolve => setTimeout(resolve, 250));
  }

  // ================= TIME PLAYED =================
  const enrichedMembers = [];
  const totalMembers = members.length;

  updateJob(jobId, 50, 'Pulling member activity (fetching current timeplayed)...');
  
  const memberIds = members.map(m => m.id);
  const currentTimeplayed = await fetchTimeplayedBatch(apiKey, memberIds, now, 5, 200);

  updateJob(jobId, 70, 'Pulling member activity (fetching historical timeplayed)...');
  
  const pastTimeplayed = await fetchTimeplayedBatch(apiKey, memberIds, oneMonthAgo, 5, 200);

  updateJob(jobId, 90, 'Processing member data...');

  for (let i = 0; i < totalMembers; i++) {
    const member = members[i];

    try {
      const nowTime = currentTimeplayed[member.id] || 0;
      const pastTime = pastTimeplayed[member.id] || 0;
      const timePlayedMonth = Math.max(0, nowTime - pastTime);

      const oc = ocStats[String(member.id)] || { success: 0, fail: 0 };
      const hits = warHits[String(member.id)] || 0;
      const totalRespect = respectTotals[String(member.id)] || 0;
      const avgRespect = hits > 0 ? (totalRespect / hits) : 0;
      const revives = reviveStats[String(member.id)] || 0;
      const costs = consumableCosts[String(member.id)] || {
        drugCost: 0,
        medCost: 0,
        boosterCost: 0,
        totalCost: 0
      };

      enrichedMembers.push({
        ...member,
        timePlayed: timePlayedMonth,
        ocSuccess: oc.success,
        ocFail: oc.fail,
        warHits: hits,
        avgRespect: Number(avgRespect.toFixed(2)),
        revives,
        drugCost: costs.drugCost,
        medCost: costs.medCost,
        boosterCost: costs.boosterCost,
        totalCostValue: costs.totalCost
      });
    } catch (err) {
      enrichedMembers.push({
        ...member,
        timePlayed: 0,
        ocSuccess: 0,
        ocFail: 0,
        warHits: 0,
        avgRespect: 0,
        revives: 0,
        drugCost: 0,
        medCost: 0,
        boosterCost: 0,
        totalCostValue: 0
      });
    }
  }

  updateJob(jobId, 98, 'Finalizing results...');

  return { members: enrichedMembers };
}

// Start job
app.post('/api/faction/start', async (req, res) => {
  const apiKey = req.body.apiKey;

  if (!apiKey) {
    return res.status(400).json({ error: 'API key required' });
  }

  const jobId = createJob();
  res.json({ jobId });

  try {
    const result = await buildFactionData(apiKey, jobId);
    completeJob(jobId, result);
  } catch (error) {
    console.error(error);
    failJob(jobId, error.message || 'Failed to fetch Torn data');
  }
});

// Poll job progress
app.get('/api/faction/progress/:jobId', (req, res) => {
  const job = jobs.get(req.params.jobId);

  if (!job) {
    return res.status(404).json({ error: 'Job not found' });
  }

  res.json(job);
});

app.listen(3000, () => {
  console.log('Server running on http://localhost:3000');
});
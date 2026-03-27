let currentFilter = 'all';
let cachedMembers = [];
let rawMembers = [];
let currentTheme = 'light';

// Initialize theme on page load
window.addEventListener('DOMContentLoaded', () => {
  const savedTheme = localStorage.getItem('theme') || 'light';
  changeTheme(savedTheme);
});

// Change theme
function changeTheme(theme) {
  // Remove all theme classes
  document.body.classList.remove('light', 'dark-gray', 'black', 'ocean-blue', 'violet', 'forest-green');
  
  // Add the new theme class
  document.body.classList.add(theme);
  currentTheme = theme;
  
  // Update dropdown selection
  const selector = document.getElementById('themeSelector');
  if (selector) {
    selector.value = theme;
  }
  
  // Save to localStorage
  localStorage.setItem('theme', theme);
}

// Handle Enter key
function handleKey(event) {
  if (event.key === 'Enter') {
    loadFaction();
  }
}

function formatMoney(value) {
  return '$' + Number(value || 0).toLocaleString();
}

function clampScore(value) {
  return Math.max(0, Math.min(100, value));
}

function getFactionType() {
  return document.getElementById('factionType')?.value || 'hybrid';
}

function calculateActivityScore(member) {
  const hoursPlayed = member.timePlayed ? member.timePlayed / 3600 : 0;

  // Base score from playtime
  const playtimeScore = Math.min(100, hoursPlayed * 2);

  // Time since last action
  const lastActionSeconds = member.last_action?.timestamp
    ? Math.floor(Date.now() / 1000) - member.last_action.timestamp
    : 999999;

  const hoursInactive = lastActionSeconds / 3600;

  let penalty = 0;

  if (hoursInactive <= 9) {
    penalty = 0;
  } else if (hoursInactive <= 24) {
    penalty = (hoursInactive - 9) * 2;
  } else if (hoursInactive <= 48) {
    penalty = 30 + ((hoursInactive - 24) * 4);
  } else {
    penalty = 100;
  }

  return Math.floor(clampScore(playtimeScore - penalty));
}

function calculateContributionScore(member, factionType) {
  const warHits = Number(member.warHits || 0);
  const avgRespect = Number(member.avgRespect || 0);
  const ocSuccess = Number(member.ocSuccess || 0);
  const revives = Number(member.revives || 0);

  // Normalized 0–100 style values
  const warHitsScore = clampScore(warHits * 2);
  const respectScore = clampScore(avgRespect * 10);
  const ocScore = clampScore(ocSuccess * 10);
  const reviveScore = clampScore(revives * 5);

  let contributionScore = 0;

  if (factionType === 'war') {
    contributionScore =
      (warHitsScore * 0.45) +
      (respectScore * 0.35) +
      (ocScore * 0.20);
  } else if (factionType === 'reviver') {
    contributionScore =
      (reviveScore * 0.70) +
      (ocScore * 0.30);
  } else {
    // hybrid
    contributionScore =
      (warHitsScore * 0.30) +
      (respectScore * 0.20) +
      (reviveScore * 0.30) +
      (ocScore * 0.20);
  }

  return Math.floor(clampScore(contributionScore));
}

function calculateTotalScore(activityScore, contributionScore) {
  return Math.floor(clampScore((contributionScore * 0.70) + (activityScore * 0.30)));
}

async function loadFaction() {
  const apiKey = document.getElementById('apiKey').value;
  const loadButton = document.getElementById('loadButton');
  const progressSection = document.getElementById('progressSection');
  const progressMessage = document.getElementById('progressMessage');
  const progressFill = document.getElementById('progressFill');
  const progressPercent = document.getElementById('progressPercent');

  try {
    loadButton.disabled = true;

    progressSection.classList.remove('hidden');
    progressMessage.textContent = 'Starting...';
    progressFill.style.width = '0%';
    progressPercent.textContent = '0%';

    const startResponse = await fetch('http://localhost:3000/api/faction/start', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ apiKey })
    });

    const startData = await startResponse.json();

    if (startData.error) {
      alert(startData.error);
      loadButton.disabled = false;
      progressSection.classList.add('hidden');
      return;
    }

    const jobId = startData.jobId;
    let complete = false;

    while (!complete) {
      const progressResponse = await fetch(`http://localhost:3000/api/faction/progress/${jobId}`);
      const progressData = await progressResponse.json();

      if (progressData.error) {
        alert(progressData.error);
        loadButton.disabled = false;
        progressSection.classList.add('hidden');
        return;
      }

      progressMessage.textContent = progressData.message || 'Working...';
      progressFill.style.width = `${progressData.progress || 0}%`;
      progressPercent.textContent = `${progressData.progress || 0}%`;

      if (progressData.status === 'complete') {
        complete = true;
        processFactionData(progressData.result);

        setTimeout(() => {
          progressSection.classList.add('hidden');
        }, 500);

      } else if (progressData.status === 'error') {
        alert(progressData.error || 'Something went wrong');
        complete = true;
        progressSection.classList.add('hidden');
      } else {
        await new Promise(resolve => setTimeout(resolve, 1000));
      }
    }

  } catch (err) {
    console.error(err);
    alert('Something went wrong');
    document.getElementById('progressSection').classList.add('hidden');
  } finally {
    loadButton.disabled = false;
  }
}

function processFactionData(data) {
  if (data.error) {
    alert(data.error.error || 'API error');
    return;
  }

  rawMembers = data.members;
  document.querySelector('.filters-section').classList.remove('hidden');
  recalculateScores();
}

function recalculateScores() {
  const factionType = getFactionType();

  const membersWithScores = rawMembers.map(member => {
    const activityScore = calculateActivityScore(member);
    const contributionScore = calculateContributionScore(member, factionType);
    const totalScore = calculateTotalScore(activityScore, contributionScore);

    return {
      ...member,
      activityScore,
      contributionScore,
      totalScore
    };
  });

  membersWithScores.sort((a, b) => b.totalScore - a.totalScore);
  cachedMembers = membersWithScores;

  displayMembers();
}

// Set filter
function setFilter(filter) {
  currentFilter = filter;
  displayMembers();
}

// Display members
function displayMembers() {
  const membersDiv = document.getElementById('members');
  membersDiv.innerHTML = '';

  let filtered = cachedMembers;

  // ✅ FILTERS NOW USE TOTAL SCORE
  if (currentFilter === 'active') {
    filtered = cachedMembers.filter(m => m.totalScore >= 70);
  } else if (currentFilter === 'medium') {
    filtered = cachedMembers.filter(m => m.totalScore >= 30 && m.totalScore < 70);
  } else if (currentFilter === 'inactive') {
    filtered = cachedMembers.filter(m => m.totalScore < 30);
  } else if (currentFilter === 'new member') {
    filtered = cachedMembers.filter(m => m.days_in_faction < 30);
  }

  filtered.forEach((member, index) => {
    const div = document.createElement('div');

    let cardClass = 'card';

    // ✅ COLOURS NOW USE TOTAL SCORE
    if (member.days_in_faction > 30) {
      if (member.totalScore >= 70) cardClass += ' active';
      else if (member.totalScore >= 30) cardClass += ' medium';
      else cardClass += ' inactive';
    } else {
      cardClass += ' recruit';
    }
  

    div.className = cardClass;

    div.innerHTML = `
      <h3>#${index + 1} <a href="https://www.torn.com/profiles.php?XID=${member.id}" target="_blank">${member.name}</a></h3>
      <p><em>${member.position}</em></p>
      
      <p><strong>Days in Faction:</strong> ${member.days_in_faction ?? 'N/A'}</p>
      <p><strong>Time Played:</strong> ${Math.floor((member.timePlayed || 0) / 3600)} hrs</p>
      <p><strong>Last Action:</strong> ${member.last_action?.relative}</p>
      
      <hr>
      
      <p><strong>War Hits:</strong> ${member.warHits}</p>
      <p><strong>Revives:</strong> ${member.revives}</p>
      <p><strong>OC:</strong> ${member.ocSuccess}/${member.ocFail}</p>
      <p><strong>Avg Respect:</strong> ${member.avgRespect}</p>
      
      <hr>
      
      <p><strong>💊 Drugs:</strong> ${formatMoney(member.drugCost)}</p>
      <p><strong>🏥 Meds:</strong> ${formatMoney(member.medCost)}</p>
      <p><strong>⚡ Boosters:</strong> ${formatMoney(member.boosterCost)}</p>
      <p><strong>Total Cost:</strong> ${formatMoney(member.totalCostValue)}</p>
      
      <hr>
      
      <p><strong>Activity:</strong> ${member.activityScore}</p>
      <p><strong>Contribution:</strong> ${member.contributionScore}</p>
      <p><strong>Total Score:</strong> ${member.totalScore}</p>
    `;

    membersDiv.appendChild(div);
  });
}
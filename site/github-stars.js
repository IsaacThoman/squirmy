const cacheKey = "squirmy:github-stars";
const maxAge = 6 * 60 * 60 * 1000;

function validCount(count) {
  return Number.isSafeInteger(count) && count >= 0;
}

function cachedStars() {
  try {
    const entry = JSON.parse(localStorage.getItem(cacheKey));
    if (!validCount(entry?.count) || !Number.isFinite(entry.fetchedAt)) return;
    const age = Date.now() - entry.fetchedAt;
    if (age >= 0 && age < maxAge) return entry.count;
  } catch {
    // Storage can be blocked or contain invalid JSON.
  }
}

async function fetchStars() {
  try {
    const response = await fetch("https://api.github.com/repos/IsaacThoman/squirmy");
    if (!response.ok) return;
    const { stargazers_count: count } = await response.json();
    if (!validCount(count)) return;
    try {
      localStorage.setItem(cacheKey, JSON.stringify({ count, fetchedAt: Date.now() }));
    } catch {
      // The count still works without storage.
    }
    return count;
  } catch {
    // Leave the GitHub link as-is when the API is unavailable.
  }
}

const count = cachedStars() ?? await fetchStars();
if (count !== undefined) {
  const stars = document.querySelector(".github-stars");
  stars.querySelector("span").textContent = new Intl.NumberFormat("en", {
    notation: "compact",
    maximumFractionDigits: 1,
  }).format(count);
  stars.setAttribute("aria-label", count === 1 ? "1 star" : `${count} stars`);
  stars.hidden = false;
}

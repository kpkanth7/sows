import { getUpcomingCatalyst } from './catalysts.js';

const FORECAST_WEIGHT = {
  strong_bullish: 1.15,
  bullish: 0.9,
  neutral: 0.4,
  bearish: -0.7,
  high_risk: -1.0,
};

const SOURCE_TIER_WEIGHT = {
  1: 1.3,
  2: 1.15,
  3: 1.0,
  4: 0.7,
};

function average(values) {
  if (!values.length) return 0;
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}

function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

function hoursSince(isoString) {
  if (!isoString) return null;
  const diff = Date.now() - new Date(isoString).getTime();
  return diff / 3600000;
}

function freshnessWeight(isoString) {
  const hours = hoursSince(isoString);
  if (hours == null) return 0.6;
  if (hours <= 6) return 1.35;
  if (hours <= 24) return 1.2;
  if (hours <= 72) return 1.0;
  if (hours <= 120) return 0.8;
  return 0.6;
}

function sourceWeight(tier) {
  return SOURCE_TIER_WEIGHT[Number(tier) || 3] || 1.0;
}

function latestSignalText(newsBucket) {
  return newsBucket?.latestSummary || newsBucket?.latestTitle || null;
}

function latestSignalTime(newsBucket) {
  return newsBucket?.latestPublishedAt || null;
}

function listPhrase(parts) {
  if (parts.length === 0) return '';
  if (parts.length === 1) return parts[0];
  if (parts.length === 2) return `${parts[0]} and ${parts[1]}`;
  return `${parts.slice(0, -1).join(', ')}, and ${parts.at(-1)}`;
}

function buildPlacementNarrative(section, evidence) {
  const drivers = evidence.filter(Boolean).slice(0, 3);
  const phrase = listPhrase(drivers);
  if (!phrase) {
    return '';
  }

  if (section === 'risk') {
    return `Placement reflects current risk from ${phrase}.`;
  }
  if (section === 'catalyst') {
    return `Placement reflects near-term catalysts from ${phrase}.`;
  }
  if (section === 'private') {
    return `Placement reflects private-market relevance supported by ${phrase}.`;
  }
  return `Placement reflects current signal strength from ${phrase}.`;
}

function normalizeStory(story) {
  if (!story) return null;
  return story.replace(/\s+/g, ' ').trim();
}

function buildNarratives({ company, latestSignal, reasonList, catalyst }) {
  const opening = latestSignal || company.investor_brief || `${company.name} has limited recent tracked evidence.`;
  const evidence = [...reasonList];
  if (catalyst?.label) {
    evidence.unshift(catalyst.label.toLowerCase());
  }

  return {
    momentum: normalizeStory(`${opening} ${buildPlacementNarrative('momentum', evidence)}`),
    risk: normalizeStory(`${opening} ${buildPlacementNarrative('risk', evidence)}`),
    catalyst: normalizeStory(`${opening} ${buildPlacementNarrative('catalyst', evidence)}`),
    private: normalizeStory(`${opening} ${buildPlacementNarrative('private', evidence)}`),
  };
}

export function buildNewsMap(newsRows) {
  const buckets = new Map();

  const ordered = [...(newsRows || [])].sort(
    (a, b) => new Date(b.published_at || 0) - new Date(a.published_at || 0),
  );

  for (const row of ordered) {
    const names = Array.isArray(row.entity_names) ? row.entity_names : [];
    const buzz = Number(row.buzz_v2 || 0);
    const sentiment = Number(row.sentiment || 0);
    const tierWeight = sourceWeight(row.source_credibility_tier);
    const recencyWeight = freshnessWeight(row.published_at);
    const compositeWeight = tierWeight * recencyWeight;

    for (const name of names) {
      if (!buckets.has(name)) {
        buckets.set(name, {
          count: 0,
          weightedCount: 0,
          buzzValues: [],
          weightedBuzzTotal: 0,
          sentimentValues: [],
          weightedSentimentTotal: 0,
          weightTotal: 0,
          categories: new Set(),
          officialHits: 0,
          latestTitle: null,
          latestSummary: null,
          latestPublishedAt: null,
          latestSource: null,
          latestCredibilityTier: null,
        });
      }
      const bucket = buckets.get(name);
      bucket.count += 1;
      bucket.weightedCount += compositeWeight;
      bucket.weightedBuzzTotal += buzz * compositeWeight;
      bucket.weightedSentimentTotal += sentiment * compositeWeight;
      bucket.weightTotal += compositeWeight;
      bucket.buzzValues.push(buzz);
      bucket.sentimentValues.push(sentiment);
      if (row.category) bucket.categories.add(row.category);
      if ((Number(row.source_credibility_tier) || 3) <= 2) bucket.officialHits += 1;

      if (!bucket.latestPublishedAt || new Date(row.published_at) > new Date(bucket.latestPublishedAt)) {
        bucket.latestTitle = row.title;
        bucket.latestSummary = row.summary;
        bucket.latestPublishedAt = row.published_at;
        bucket.latestSource = row.source;
        bucket.latestCredibilityTier = row.source_credibility_tier;
      }
    }
  }

  return new Map(
    Array.from(buckets.entries()).map(([name, bucket]) => [
      name,
      {
        ...bucket,
        buzzAvg: average(bucket.buzzValues),
        buzzWeightedAvg: bucket.weightTotal ? bucket.weightedBuzzTotal / bucket.weightTotal : 0,
        sentimentAvg: average(bucket.sentimentValues),
        sentimentWeightedAvg: bucket.weightTotal ? bucket.weightedSentimentTotal / bucket.weightTotal : 0,
        categories: Array.from(bucket.categories),
      },
    ]),
  );
}

export function buildForecastRows(companies, newsMap, darkHorseMap, earningsMap, upgradeMap, insiderMap, eventMap) {
  const summaries = companies.map((company) => {
    const news = newsMap.get(company.name) || {
      count: 0,
      weightedCount: 0,
      buzzAvg: 0,
      buzzWeightedAvg: 0,
      sentimentAvg: 0,
      sentimentWeightedAvg: 0,
      categories: [],
      officialHits: 0,
      latestTitle: null,
      latestSummary: null,
      latestPublishedAt: null,
      latestSource: null,
      latestCredibilityTier: null,
    };
    const darkHorse = darkHorseMap.get(company.id);
    const earnings = earningsMap.get(company.id) || [];
    const catalyst = getUpcomingCatalyst({ company, eventMap, earnings });
    const upgrades = upgradeMap.get(company.id) || { up: 0, down: 0 };
    const insider = insiderMap.get(company.id) || { buys: 0, sells: 0 };
    const daysToCatalyst = catalyst
      ? Math.round((new Date(catalyst.date) - new Date(new Date().toISOString().slice(0, 10))) / 86400000)
      : null;
    const forecastConfidence = Number(company.forecast_confidence || 0);
    const forecastTilt = FORECAST_WEIGHT[company.forecast_direction] || 0;
    const sentimentAvg = Number(news.sentimentWeightedAvg || 0);
    const buzzAvg = Number(news.buzzWeightedAvg || 0);
    const articleCount = Number(news.count || 0);
    const weightedArticleCount = Number(news.weightedCount || 0);
    const darkHorseScore = Number(darkHorse?.score || 0);
    const upgradeDelta = upgrades.up - upgrades.down;
    const insiderBias = insider.buys - insider.sells;
    const upcomingCatalyst = daysToCatalyst != null && daysToCatalyst >= 0 && daysToCatalyst <= 45;
    const freshestHours = hoursSince(news.latestPublishedAt);
    const freshnessBoost = freshestHours == null
      ? 0
      : freshestHours <= 24
        ? 12
        : freshestHours <= 72
          ? 6
          : 0;
    const stalenessPenalty = freshestHours != null && freshestHours > 120 ? 10 : 0;
    const officialBoost = Math.min(Number(news.officialHits || 0) * 4, 12);

    const reasons = [];
    if (weightedArticleCount >= 2.4) reasons.push(`${articleCount} recent news items`);
    if (buzzAvg >= 35) reasons.push(`elevated buzz (${Math.round(buzzAvg)})`);
    if (sentimentAvg >= 0.18) reasons.push('positive tone');
    if (sentimentAvg <= -0.18) reasons.push('negative tone');
    if (darkHorseScore >= 55) reasons.push(`dark-horse score ${Math.round(darkHorseScore)}`);
    if (upgradeDelta > 0) reasons.push(`${upgrades.up} analyst upgrades`);
    if (upgradeDelta < 0) reasons.push(`${upgrades.down} analyst downgrades`);
    if (insiderBias > 0) reasons.push('net insider buying');
    if (insiderBias < 0) reasons.push('net insider selling');
    if (officialBoost > 0) reasons.push('high-trust sources');
    if (upcomingCatalyst && catalyst) {
      reasons.push(`${catalyst.type.replace(/_/g, ' ')} in ${daysToCatalyst === 0 ? 'today' : `${daysToCatalyst}d`}`);
    }

    const momentumScore = clamp(
      forecastConfidence * Math.max(forecastTilt, 0) * 0.28 +
      weightedArticleCount * 11 +
      Math.max(sentimentAvg, 0) * 32 +
      buzzAvg * 0.38 +
      darkHorseScore * 0.22 +
      Math.max(upgradeDelta, 0) * 10 +
      Math.max(insiderBias, 0) / 40000 +
      officialBoost +
      freshnessBoost +
      (upcomingCatalyst ? 16 - Math.min(daysToCatalyst, 16) : 0) -
      stalenessPenalty,
      0,
      100,
    );

    const riskScore = clamp(
      (company.forecast_direction === 'bearish' ? 22 : 0) +
      (company.forecast_direction === 'high_risk' ? 36 : 0) +
      Math.max(-sentimentAvg, 0) * 40 +
      Math.max(-upgradeDelta, 0) * 10 +
      Math.max(-insiderBias, 0) / 35000 +
      Number(company.controversy_score || 0) * 0.28 +
      (news.categories.includes('controversy') ? 10 : 0) +
      (stalenessPenalty > 0 ? 4 : 0),
      0,
      100,
    );

    const catalystScore = clamp(
      (upcomingCatalyst ? 62 - Math.min(daysToCatalyst * 2, 42) : 0) +
      (catalyst?.scoreBoost || 0) +
      weightedArticleCount * 5 +
      Math.max(buzzAvg - 20, 0) * 0.32 +
      officialBoost +
      freshnessBoost * 0.5,
      0,
      100,
    );

    const privateScore = clamp(
      company.is_private
        ? Number(company.last_valuation || 0) / 1e10 +
          weightedArticleCount * 6 +
          Math.max(sentimentAvg, 0) * 26 +
          Math.max(forecastConfidence * Math.max(forecastTilt, 0) * 0.24, 0) +
          officialBoost +
          freshnessBoost
        : 0,
      0,
      100,
    );

    const latestHeadline = latestSignalText(news);
    const narratives = buildNarratives({
      company,
      latestSignal: latestHeadline,
      reasonList: reasons,
      catalyst,
    });

    return {
      id: company.id,
      name: company.name,
      ticker: company.ticker,
      sector: company.sector,
      isPrivate: company.is_private,
      forecast_direction: company.forecast_direction,
      forecast_confidence: company.forecast_confidence,
      investorBrief: company.investor_brief,
      articleCount,
      buzzAvg,
      sentimentAvg,
      darkHorseScore,
      reasons: reasons.slice(0, 4),
      latestHeadline,
      latestPublishedAt: latestSignalTime(news),
      latestSource: news.latestSource || null,
      latestCredibilityTier: news.latestCredibilityTier || null,
      summary: narratives.momentum,
      narratives,
      nextEventLabel: catalyst?.label || null,
      latestValuation: company.last_valuation,
      marketCap: company.market_cap,
      momentumScore,
      riskScore,
      catalystScore,
      privateScore,
    };
  });

  return {
    momentumLeaders: summaries
      .filter((row) => row.momentumScore > 0)
      .sort((a, b) => b.momentumScore - a.momentumScore)
      .slice(0, 6),
    riskBuildUp: summaries
      .filter((row) => row.riskScore > 0)
      .sort((a, b) => b.riskScore - a.riskScore)
      .slice(0, 6),
    catalystsAhead: summaries
      .filter((row) => row.catalystScore > 0)
      .sort((a, b) => b.catalystScore - a.catalystScore)
      .slice(0, 6),
    privateWatchlist: summaries
      .filter((row) => row.isPrivate)
      .sort((a, b) => b.privateScore - a.privateScore)
      .slice(0, 6),
  };
}

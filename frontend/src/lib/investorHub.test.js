import test from 'node:test';
import assert from 'node:assert/strict';
import { buildNewsMap, buildForecastRows } from './investorHub.js';

test('buildNewsMap keeps the most recent signal metadata per company', () => {
  const newsMap = buildNewsMap([
    {
      title: 'Older Amazon launch',
      summary: 'An older summary',
      source: 'blog',
      source_credibility_tier: 3,
      entity_names: ['Amazon'],
      buzz_v2: 70,
      sentiment: 0.4,
      category: 'release',
      published_at: '2026-06-27T12:00:00.000Z',
    },
    {
      title: 'Newest Amazon launch',
      summary: 'The newest summary',
      source: 'amazon',
      source_credibility_tier: 1,
      entity_names: ['Amazon'],
      buzz_v2: 45,
      sentiment: 0.2,
      category: 'release',
      published_at: '2026-07-01T11:00:00.000Z',
    },
  ]);

  const amazon = newsMap.get('Amazon');

  assert.equal(amazon.latestTitle, 'Newest Amazon launch');
  assert.equal(amazon.latestSummary, 'The newest summary');
  assert.equal(amazon.latestSource, 'amazon');
});

test('buildForecastRows prefers a recent signal-driven story over a stale investor brief', () => {
  const companies = [{
    id: '1',
    name: 'Amazon',
    ticker: 'AMZN',
    is_private: false,
    sector: 'Technology',
    forecast_direction: 'bullish',
    forecast_confidence: 81,
    investor_brief: 'Old cached brief that should not be the primary story.',
    market_cap: 100,
    last_valuation: null,
    momentum_score: null,
    risk_score: null,
    catalyst_score: null,
    controversy_score: 0,
    recent_event: null,
    recent_event_date: null,
  }];

  const newsMap = buildNewsMap([
    {
      title: 'Amazon unveils new Bedrock agent tooling',
      summary: 'Amazon launched new Bedrock agent tooling for developers.',
      source: 'amazon',
      source_credibility_tier: 1,
      entity_names: ['Amazon'],
      buzz_v2: 62,
      sentiment: 0.45,
      category: 'release',
      published_at: new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString(),
    },
  ]);

  const rows = buildForecastRows(
    companies,
    newsMap,
    new Map(),
    new Map(),
    new Map(),
    new Map(),
    new Map(),
  );

  assert.match(rows.momentumLeaders[0].narratives.momentum, /Bedrock agent tooling/i);
  assert.match(rows.momentumLeaders[0].narratives.momentum, /Placement reflects/i);
  assert.doesNotMatch(rows.momentumLeaders[0].narratives.momentum, /Old cached brief/i);
});

test('buildForecastRows rewards fresher high-quality signals in momentum scoring', () => {
  const companies = [{
    id: '1',
    name: 'Amazon',
    ticker: 'AMZN',
    is_private: false,
    sector: 'Technology',
    forecast_direction: 'neutral',
    forecast_confidence: 50,
    investor_brief: '',
    market_cap: 100,
    last_valuation: null,
    momentum_score: null,
    risk_score: null,
    catalyst_score: null,
    controversy_score: 0,
    recent_event: null,
    recent_event_date: null,
  }];

  const freshRows = buildForecastRows(
    companies,
    buildNewsMap([{
      title: 'Fresh official launch',
      summary: 'A fresh official launch',
      source: 'amazon',
      source_credibility_tier: 1,
      entity_names: ['Amazon'],
      buzz_v2: 35,
      sentiment: 0.4,
      category: 'release',
      published_at: new Date(Date.now() - 60 * 60 * 1000).toISOString(),
    }]),
    new Map(),
    new Map(),
    new Map(),
    new Map(),
    new Map(),
  );

  const staleRows = buildForecastRows(
    companies,
    buildNewsMap([{
      title: 'Older low-trust rumor',
      summary: 'An older rumor',
      source: 'rumor',
      source_credibility_tier: 4,
      entity_names: ['Amazon'],
      buzz_v2: 35,
      sentiment: 0.4,
      category: 'ai',
      published_at: new Date(Date.now() - 6 * 24 * 60 * 60 * 1000).toISOString(),
    }]),
    new Map(),
    new Map(),
    new Map(),
    new Map(),
    new Map(),
  );

  assert.ok(freshRows.momentumLeaders[0].momentumScore > staleRows.momentumLeaders[0].momentumScore);
});

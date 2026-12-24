import os
import logging
from datetime import datetime, timedelta, timezone
from pathlib import Path
import re
from dotenv import load_dotenv
import sys
from companies_config import REQUIRES_CONTEXT

ROOT_ENV = Path(__file__).resolve().parents[1] / ".env"
if ROOT_ENV.exists():
    load_dotenv(ROOT_ENV)
load_dotenv()

logging.basicConfig(level=logging.INFO)
logger = logging.getLogger(__name__)

# The repository contains a `supabase/` directory for schema files, which can
# shadow the pip package when the repo root is on sys.path. Temporarily remove
# the repo root so we import the actual Supabase client library from site-packages.
_repo_root = Path(__file__).resolve().parents[1]
_original_sys_path = sys.path[:]
try:
    sys.path = [
        p for p in sys.path
        if Path(p or '.').resolve() != _repo_root
    ]
    from supabase import create_client, Client
finally:
    sys.path = _original_sys_path

LLM_QUOTA_DEFAULTS = {
    "groq": {"daily_limit": 1000, "per_min_limit": 30},
    "gemini": {"daily_limit": 1000, "per_min_limit": 15},
    "cerebras": {"daily_limit": 1000, "per_min_limit": 30},
    "openrouter": {"daily_limit": 1000, "per_min_limit": 20},
}

def get_client() -> Client:
    supabase_url = os.environ.get('SUPABASE_URL', '')
    supabase_key = os.environ.get('SUPABASE_SERVICE_ROLE_KEY', '')
    if not supabase_url or not supabase_key:
        raise RuntimeError("SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY not set")
    return create_client(supabase_url, supabase_key)


def _parse_timestamp(value):
    if not value:
        return None
    if isinstance(value, datetime):
        return value if value.tzinfo else value.replace(tzinfo=timezone.utc)
    try:
        text = str(value).replace("Z", "+00:00")
        parsed = datetime.fromisoformat(text)
        return parsed if parsed.tzinfo else parsed.replace(tzinfo=timezone.utc)
    except Exception:
        return None


def _minute_bucket_calls(row: dict, now: datetime) -> int:
    last_updated = _parse_timestamp(row.get("last_updated"))
    if not last_updated:
        return 0
    if now - last_updated >= timedelta(minutes=1):
        return 0
    return int(row.get("calls_this_min") or 0)

def check_quota(sb: Client, source_name: str, cost: int = 1) -> bool:
    """Returns True if daily and minute budgets are both comfortably available."""
    try:
        res = sb.table("api_quota_log").select("*").eq("source_name", source_name).execute()
        if not res.data:
            defaults = LLM_QUOTA_DEFAULTS.get(source_name)
            if defaults:
                sb.table("api_quota_log").upsert({
                    "source_name": source_name,
                    "calls_today": 0,
                    "daily_limit": defaults["daily_limit"],
                    "calls_this_min": 0,
                    "per_min_limit": defaults["per_min_limit"],
                    "last_reset": str(datetime.now(timezone.utc).date())
                }, on_conflict="source_name").execute()
                return True
            return True
        row = res.data[0]
        now = datetime.now(timezone.utc)
        today = str(now.date())

        if row.get("last_reset") != today:
            sb.table("api_quota_log").update({
                "calls_today": 0,
                "last_reset": today
            }).eq("source_name", source_name).execute()
            row["calls_today"] = 0
            row["calls_this_min"] = 0

        calls_today = row.get("calls_today", 0)
        daily_limit = row.get("daily_limit", 100)
        if calls_today + cost > daily_limit * 0.9:
            logger.warning(f"Quota near limit for {source_name}: {calls_today}/{daily_limit}")
            return False

        per_min_limit = row.get("per_min_limit")
        if per_min_limit:
            calls_this_min = _minute_bucket_calls(row, now)
            if calls_this_min + cost > per_min_limit * 0.9:
                logger.warning(f"Minute quota near limit for {source_name}: {calls_this_min}/{per_min_limit}")
                return False

        return True
    except Exception as e:
        logger.error(f"Error in check_quota: {e}")
        return False  # Fail-safe: deny on error rather than blow past API limits

def log_api_call(sb: Client, source_name: str, cost: int = 1):
    """Increment daily and minute counters. Upserts the row if it does not exist yet."""
    try:
        res = (
            sb.table("api_quota_log")
            .select("calls_today, calls_this_min, daily_limit, per_min_limit, last_reset, last_updated")
            .eq("source_name", source_name)
            .execute()
        )
        now = datetime.now(timezone.utc)
        today = str(now.date())
        if not res.data:
            defaults = LLM_QUOTA_DEFAULTS.get(source_name, {})
            # No row yet — create one so tracking works on a fresh DB
            sb.table("api_quota_log").upsert({
                "source_name": source_name,
                "calls_today": cost,
                "daily_limit": defaults.get("daily_limit", 1000),
                "calls_this_min": cost,
                "per_min_limit": defaults.get("per_min_limit"),
                "last_reset": today,
                "last_updated": now.isoformat(),
            }, on_conflict="source_name").execute()
            return
        row = res.data[0]
        calls_today = int(row.get("calls_today") or 0)
        if row.get("last_reset") != today:
            calls_today = 0

        calls_this_min = _minute_bucket_calls(row, now)

        sb.table("api_quota_log").update({
            "calls_today": calls_today + cost,
            "calls_this_min": calls_this_min + cost,
            "last_reset": today,
            "last_updated": now.isoformat(),
        }).eq("source_name", source_name).execute()
    except Exception as e:
        logger.error(f"Error in log_api_call: {e}")

def record_health(sb: Client, job_name: str, status: str, detail: str = None):
    """Write last-run status for a job so failures are visible on the dashboard.

    Also records a history row so the /status page can compute a 24h success rate.
    """
    row = {
        "job_name": job_name,
        "status": status,
        "detail": (detail or "")[:500],
        "last_run": datetime.now(timezone.utc).isoformat(),
    }
    try:
        sb.table("health_checks").upsert(row, on_conflict="job_name").execute()
        try:
            sb.table("health_check_history").insert(row).execute()
        except Exception as hist_err:
            # Degrade gracefully until schema is re-run to add health_check_history.
            logger.warning(
                "health_check_history insert failed (schema may not be applied yet): %s",
                hist_err,
            )
    except Exception as e:
        logger.error(f"Error in record_health for {job_name}: {e}")


class _JobHealthHandler(logging.Handler):
    def __init__(self):
        super().__init__(logging.WARNING)
        self.failures = 0

    def emit(self, record):
        if Path(record.pathname).resolve().parent != _repo_root / "scripts":
            return
        if record.levelno >= logging.ERROR or getattr(record, "health_partial", False):
            self.failures += 1


def run_with_health(job_name, job):
    """Record clean, degraded and failed execution outcomes while preserving job exit behavior."""
    handler = _JobHealthHandler()
    root_logger = logging.getLogger()
    root_logger.addHandler(handler)
    status, detail = "ok", None
    try:
        result = job()
        if isinstance(result, dict):
            status, detail = result.get("status", "ok"), result.get("detail")
        if status == "ok" and handler.failures:
            status = "partial"
            detail = f"{handler.failures} errors or incomplete operations reported. See job logs."
        return result
    except Exception as exc:
        status = "error"
        detail = f"{type(exc).__name__}. See job logs."
        raise
    finally:
        root_logger.removeHandler(handler)
        try:
            record_health(get_client(), job_name, status, detail)
        except Exception as exc:
            logger.warning("Could not record health for %s: %s", job_name, exc)

COMPANY_SYNONYMS = {
    'Google': ['googl', 'goog', 'alphabet', 'google cloud', 'gemma', 'gemma-2', 'gemini'],
    'Microsoft': ['msft', 'microsoft corp', 'microsoft corporation', 'phi-3', 'phi-4'],
    'Apple': ['aapl', 'apple inc', 'apple inc.'],
    'NVIDIA': ['nvda', 'nvidia corp', 'nvidia corporation'],
    'Meta': ['facebook', 'fb', 'meta platforms', 'meta platforms inc.', 'llama', 'llama-3', 'meta-llama'],
    'Amazon': ['amzn', 'amazon.com', 'aws', 'amazon web services'],
    'Tesla': ['tsla', 'tesla motors'],
    'Mistral': ['mistral ai', 'mistralai', 'pixtral', 'codestral'],
    'Stability AI': ['stability.ai', 'stabilityai', 'stable diffusion', 'sdxl'],
    'HuggingFace': ['hugging face', 'huggingface.co', 'hf'],
    'Perplexity': ['perplexity ai', 'perplexity.ai', 'perplexity-ai'],
    'Salesforce': ['crm', 'salesforce.com'],
    'xAI': ['x.ai', 'grok'],
    'Together AI': ['together.ai', 'togethercomputer'],
    'Supabase': ['supabase'],
    'Vercel': ['vercel'],
    'OpenAI': ['gpt-4', 'gpt-4o', 'chatgpt', 'whisper', 'sora', 'o1-preview', 'o1-mini'],
    'Anthropic': ['claude', 'claude-3', 'claude-3.5', 'claude-3.5-sonnet', 'sonnet']
}

AMBIGUOUS_ENTITY_CONTEXT = {
    'Modal': [
        'modal labs', 'modal.com', 'serverless', 'gpu', 'inference',
        'cloud compute', 'ai infrastructure', 'container', 'compute platform',
    ],
    'Notion': [
        'notion ai', 'notion.so', 'workspace', 'productivity', 'notes',
        'docs', 'database', 'calendar', 'collaboration app',
    ],
    'Linear': [
        'linear.app', 'issue tracker', 'project management', 'roadmap',
        'sprint', 'bug tracking', 'engineering teams', 'software teams',
    ],
    'Unity': [
        'unity software', 'unity technologies', 'game engine', 'runtime',
        'developers', 'game developers', 'unity ads', '3d content',
    ],
    'Together AI': [
        'together ai', 'together.ai', 'togethercomputer', 'open-model',
        'open model', 'inference api', 'gpu cloud',
    ],
}


def _has_ambiguous_entity_context(text_lower: str, entity: str) -> bool:
    context_terms = AMBIGUOUS_ENTITY_CONTEXT.get(entity)
    if not context_terms:
        return True
    return any(term in text_lower for term in context_terms)


def extract_entities(text: str, known_entities: list) -> list:
    """Find company/tech mentions in text (case-insensitive)"""
    if not text:
        return []
    
    found = set()
    text_lower = text.lower()
    
    for entity in known_entities:
        # Match canonical name
        pattern = r'\b' + re.escape(entity.lower()) + r'\b'
        if re.search(pattern, text_lower):
            if entity in REQUIRES_CONTEXT and not _has_ambiguous_entity_context(text_lower, entity):
                continue
            found.add(entity)
            continue
            
        # Match synonyms/tickers
        syns = COMPANY_SYNONYMS.get(entity, [])
        for syn in syns:
            syn_pattern = r'\b' + re.escape(syn.lower()) + r'\b'
            if re.search(syn_pattern, text_lower):
                found.add(entity)
                break
            
    return list(found)

if __name__ == '__main__':
    print("DB module loaded.")

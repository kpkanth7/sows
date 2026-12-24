import logging

import pytest

import db


class FakeHealthTable:
    def __init__(self, rows, name):
        self.rows = rows
        self.name = name

    def upsert(self, row, **kwargs):
        self.rows.append((self.name, row.copy()))
        return self

    def insert(self, row):
        self.rows.append((self.name, row.copy()))
        return self

    def execute(self):
        return None


class FakeHealthClient:
    def __init__(self):
        self.rows = []

    def table(self, name):
        return FakeHealthTable(self.rows, name)


def emit_project_log(level, *, partial=False):
    record = logging.LogRecord('job', level, db.__file__, 1, 'private log detail', (), None)
    record.health_partial = partial
    logging.getLogger('job').handle(record)


@pytest.mark.parametrize('level,partial,expected', [
    (logging.WARNING, False, 'ok'),
    (logging.ERROR, False, 'partial'),
    (logging.WARNING, True, 'partial'),
])
def test_job_health_records_latest_and_history(monkeypatch, level, partial, expected):
    client = FakeHealthClient()
    monkeypatch.setattr(db, 'get_client', lambda: client)
    db.run_with_health('job', lambda: emit_project_log(level, partial=partial))
    assert [table for table, _ in client.rows] == ['health_checks', 'health_check_history']
    latest, history = [row for _, row in client.rows]
    assert latest == history
    assert latest['status'] == expected
    assert 'private log detail' not in latest['detail']


def test_fatal_job_error_is_recorded_and_raised(monkeypatch):
    client = FakeHealthClient()
    monkeypatch.setattr(db, 'get_client', lambda: client)

    def fail():
        raise ValueError('private error detail')

    with pytest.raises(ValueError, match='private error detail'):
        db.run_with_health('job', fail)
    assert client.rows[0][1]['status'] == 'error'
    assert client.rows[0][1]['detail'] == 'ValueError. See job logs.'


def test_explicit_partial_result_preserved(monkeypatch):
    client = FakeHealthClient()
    monkeypatch.setattr(db, 'get_client', lambda: client)
    result = {'status': 'partial', 'detail': 'No signals available.'}
    assert db.run_with_health('job', lambda: result) == result
    assert client.rows[0][1]['status'] == 'partial'
    assert client.rows[0][1]['detail'] == result['detail']

"""Cluster B1 regression tests for jobs (F209): their durations are measured with a monotonic clock."""

from __future__ import annotations

import time

from ligandry.api import jobs


def test_a_jobs_elapsed_time_does_not_follow_a_wall_clock_that_steps_back():
    job = jobs.Job(id="abc", kind="export", title="t")
    job.started_at = 5000.0                                                      # wall-clock stamps, shown as times
    job._t_started = time.monotonic() - 12.0                                     # it has been running twelve seconds by the monotonic clock
    assert 11.5 < job.elapsed() < 13.5
    job.finished_at = 4000.0                                                     # a finish stamp before the start (the clock stepped back) changes nothing
    job._t_finished = job._t_started + 7.25
    assert job.elapsed() == 7.25


def test_a_finished_job_reports_the_duration_it_measured_and_keeps_it():
    job = jobs.start("export", lambda ctx: time.sleep(0.2), title="t")
    deadline = time.monotonic() + 10
    while not job.closed.is_set() and time.monotonic() < deadline:
        time.sleep(0.01)
    assert job.status == "finished"
    first = job.elapsed()
    time.sleep(0.15)
    assert first >= 0.2 and job.elapsed() == first                                # stopped at the end, not still counting
    finished = [e for e in job.events.since(0)[0] if e["type"] == "job.finished"][0]
    assert finished["duration_s"] == first

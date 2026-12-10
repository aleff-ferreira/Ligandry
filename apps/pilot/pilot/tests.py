import uuid
from urllib.parse import urlencode
from unittest.mock import patch

from django.contrib.auth import get_user_model
from django.test import TestCase
from django.urls import reverse

from .models import Screen


class TesterAccessTests(TestCase):
    @classmethod
    def setUpTestData(cls):
        cls.owner = get_user_model().objects.create_user("tester-a")
        cls.other = get_user_model().objects.create_user("tester-b")

    def submit(self, **changes):
        fields = {"seed": 17, "molecules": ["biotin"], "submission": str(self.submission), **changes}
        return self.client.post(
            reverse("home"),
            urlencode(fields, doseq=True),
            content_type="application/x-www-form-urlencoded",
            secure=True,
        )

    def setUp(self):
        self.submission = uuid.uuid4()

    @patch("pilot.views.worker_online", return_value=True)
    def test_only_an_authenticated_tester_can_queue_and_retries_are_idempotent(self, online):
        self.assertEqual(self.submit().status_code, 302)
        self.assertFalse(Screen.objects.exists())
        self.client.force_login(self.owner)
        first = self.submit()
        job = Screen.objects.get(owner=self.owner)
        self.assertRedirects(first, reverse("screen", kwargs={"pk": job.pk}), fetch_redirect_response=False)
        job.status = Screen.Status.DONE
        job.save()
        self.assertEqual(self.submit().url, first.url)
        self.assertEqual(Screen.objects.count(), 1)

    def test_results_and_every_download_belong_to_the_owner(self):
        job = Screen.objects.create(
            owner=self.owner,
            seed=17,
            molecules=["biotin"],
            status="done",
            result={
                "rows": [
                    {
                        "id": "biotin",
                        "label": "D-biotina",
                        "poses": 10,
                        "score": -8,
                        "model": {},
                        "pdbqt": "ROOT\n",
                    }
                ]
            },
        )
        paths = [reverse("screen", args=[job.pk])] + [
            reverse("download", args=[job.pk, kind]) for kind in ("csv", "json", "biotin.pdbqt")
        ]
        self.client.force_login(self.other)
        for path in paths:
            self.assertEqual(self.client.get(path, secure=True).status_code, 404)
        self.client.force_login(self.owner)
        for path in paths:
            response = self.client.get(path, secure=True)
            self.assertEqual(response.status_code, 200)
            self.assertIn("no-store", response["Cache-Control"])

    @patch("pilot.views.worker_online", return_value=False)
    def test_offline_station_does_not_accept_jobs(self, online):
        self.client.force_login(self.owner)
        self.assertEqual(self.submit().status_code, 503)
        self.assertFalse(Screen.objects.exists())

    @patch("pilot.views.worker_online", return_value=True)
    def test_one_active_job_per_user_and_daily_limit(self, online):
        self.client.force_login(self.owner)
        job_url = self.submit().url
        self.assertEqual(self.submit(submission=str(uuid.uuid4())).url, job_url)
        self.assertEqual(Screen.objects.count(), 1)
        Screen.objects.update(status="done")
        with patch("pilot.views.DAILY_LIMIT", 1):
            self.assertEqual(self.submit(submission=str(uuid.uuid4())).status_code, 429)
        self.assertEqual(Screen.objects.count(), 1)

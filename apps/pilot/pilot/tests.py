import uuid
from hashlib import sha256
from urllib.parse import urlencode
from unittest.mock import patch

from django.conf import settings
from django.contrib.auth import get_user_model
from django.test import TestCase
from django.urls import reverse

from .i18n import COPY, LUSOPHONE_COUNTRIES, resolve_language
from .models import Screen, Submission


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
    def test_a_job_waits_for_approval_and_nothing_limits_how_many_a_tester_may_ask_for(self, online):
        self.client.force_login(self.owner)
        for _ in range(15):                                          # no daily limit, and no single active job
            self.assertEqual(self.submit(submission=str(uuid.uuid4())).status_code, 302)
        self.assertEqual(Screen.objects.count(), 15)
        self.assertEqual(set(Screen.objects.values_list("status", flat=True)), {"awaiting"})
        held = Submission.objects.filter(kind="example", state="pending")
        self.assertEqual(held.count(), 15)
        self.assertGreater(held.first().estimate["seconds"]["typical"], 0)       # the operator sees what it would take

    @patch("pilot.views.worker_online", return_value=True)
    def test_the_operators_own_jobs_start_at_once(self, online):
        staff = get_user_model().objects.create_user("operator", is_staff=True)
        self.client.force_login(staff)
        self.submit()
        self.assertEqual(Screen.objects.get(owner=staff).status, "queued")
        self.assertFalse(Submission.objects.exists())


class LocalizationTests(TestCase):
    @classmethod
    def setUpTestData(cls):
        cls.owner = get_user_model().objects.create_user("tester-i18n")

    def test_copy_key_parity_and_no_portuguese_flag(self):
        self.assertEqual(set(COPY["pt-BR"].keys()), set(COPY["en-GB"].keys()))
        for lang, entries in COPY.items():
            for key, value in entries.items():
                self.assertTrue(value.strip(), f"Empty {lang} key: {key}")
                self.assertNotIn("🇵🇹", value)

    def test_public_preview_is_local_and_labels_the_inferred_connections(self):
        for name in ("login", "register"):
            for language in ("pt-BR", "en-GB"):
                response = self.client.get(reverse(name), {"lang": language}, secure=True)
                self.assertContains(response, 'name="color-scheme" content="dark light"')
                for asset in ("bench.css", "pilot.css", "viewer.js", "mark.svg"):
                    tag = sha256((settings.STATIC_ROOT / asset).read_bytes()).hexdigest()[:16]
                    self.assertContains(response, f'"/ligandry/static/{asset}?v={tag}"')
                self.assertContains(response, 'data-reference="' + reverse("reference") + '"')
                self.assertContains(response, COPY[language]["viewer_bonds"])
                self.assertNotRegex(response.content.decode(), r'<form\b[^>]*\brole="group"')
                self.assertContains(response, 'data-aw-switcher="true"')
                self.assertIn("script-src 'self'", response["Content-Security-Policy"])

    def test_geo_and_browser_fallback_resolution(self):
        for cc in LUSOPHONE_COUNTRIES:
            self.assertEqual(resolve_language(country=cc, accept_language="en-GB"), "pt-BR")
        for cc in ("GB", "US", "DE", "CA"):
            self.assertEqual(resolve_language(country=cc, accept_language="pt-BR"), "en-GB")
        self.assertEqual(resolve_language(country="XX", accept_language="pt-AO,pt;q=0.9"), "pt-BR")
        self.assertEqual(resolve_language(country="T1", accept_language="en-GB,en;q=0.9"), "en-GB")
        self.assertEqual(resolve_language(country="", accept_language="de-DE,de;q=0.9"), "en-GB")
        self.assertEqual(resolve_language(explicit="en-GB", country="PT", accept_language="pt-PT"), "en-GB")
        self.assertEqual(resolve_language(explicit="pt-BR", country="GB", accept_language="en-GB"), "pt-BR")

    def test_first_visit_geo_detection_and_switcher_labels(self):
        resp_pt = self.client.get(reverse("login"), secure=True, HTTP_CF_IPCOUNTRY="MZ", HTTP_ACCEPT_LANGUAGE="en-GB")
        self.assertEqual(resp_pt.status_code, 200)
        html_pt = resp_pt.content.decode()
        self.assertIn('<html lang="pt-BR">', html_pt)
        self.assertIn("Triagem molecular", html_pt)
        self.assertIn("🇧🇷</span> Português (Brasil)", html_pt)
        self.assertIn("🇬🇧</span> English (UK)", html_pt)
        self.assertNotIn("🇵🇹", html_pt)
        self.assertIn("Accept-Language", resp_pt["Vary"])
        self.assertIn("Cookie", resp_pt["Vary"])

        resp_gb = self.client.get(reverse("login"), secure=True, HTTP_CF_IPCOUNTRY="GB", HTTP_ACCEPT_LANGUAGE="pt-BR")
        html_gb = resp_gb.content.decode()
        self.assertIn('<html lang="en-GB">', html_gb)
        self.assertIn("Molecular screening", html_gb)
        self.assertIn("Sign in to Ligandry", html_gb)
        self.assertNotIn("Entre no Ligandry", html_gb)
        self.assertNotIn("🇵🇹", html_gb)

    @patch("pilot.views.worker_online", return_value=True)
    def test_explicit_switch_overrides_geo_persists_and_keeps_deep_link(self, online):
        job = Screen.objects.create(
            owner=self.owner,
            seed=42,
            molecules=["biotin", "caffeine"],
            status="done",
            result={
                "engine": "AutoDock-GPU",
                "version": "1.6",
                "device": "RTX",
                "seconds": 3.4,
                "rows": [
                    {"id": "biotin", "label": "D-biotina", "poses": 10, "score": -9.12, "model": {}, "pdbqt": "ROOT\n"},
                    {"id": "caffeine", "label": "Cafeína", "poses": 10, "score": -5.40, "model": {}, "pdbqt": "ROOT\n"},
                ],
            },
        )
        screen_url = reverse("screen", args=[job.pk])
        self.client.force_login(self.owner)
        switch_resp = self.client.post(
            reverse("set_language"),
            urlencode({"lang": "en-GB", "next": screen_url + "?lang=pt-BR"}),
            content_type="application/x-www-form-urlencoded",
            secure=True,
            HTTP_CF_IPCOUNTRY="BR",
        )
        self.assertEqual(switch_resp.status_code, 302)
        self.assertEqual(switch_resp.url, screen_url)
        self.assertEqual(self.client.cookies["aw_lang"].value, "en-GB")

        # Subsequent visit from BR stays en-GB on both deep-link screen and home
        screen_resp = self.client.get(screen_url, secure=True, HTTP_CF_IPCOUNTRY="BR", HTTP_ACCEPT_LANGUAGE="pt-BR")
        screen_html = screen_resp.content.decode()
        self.assertIn('<html lang="en-GB">', screen_html)
        self.assertIn("Screen result", screen_html)
        self.assertIn("D-biotin", screen_html)
        self.assertIn("Caffeine", screen_html)
        self.assertIn("more favourable pose", screen_html)
        self.assertNotIn("Resultado da triagem", screen_html)

        home_resp = self.client.get(reverse("home"), secure=True, HTTP_CF_IPCOUNTRY="BR", HTTP_ACCEPT_LANGUAGE="pt-BR")
        home_html = home_resp.content.decode()
        self.assertIn('<html lang="en-GB">', home_html)
        self.assertIn("My workbench", home_html)
        self.assertIn("Streptavidin", home_html)
        self.assertIn("Completed", home_html)

        # Open-redirect protection on next parameter
        evil_resp = self.client.post(
            reverse("set_language"),
            urlencode({"lang": "pt-BR", "next": "https://evil.example/phish"}),
            content_type="application/x-www-form-urlencoded",
            secure=True,
        )
        self.assertEqual(evil_resp.status_code, 302)
        self.assertEqual(evil_resp.url, "/ligandry/")

    def test_failed_job_error_translated_in_en_gb(self):
        job = Screen.objects.create(
            owner=self.owner,
            seed=7,
            molecules=[],
            smiles="XXX",
            status="failed",
            error="O Ligandry não conseguiu preparar a estrutura 3D desse SMILES.",
        )
        self.client.force_login(self.owner)
        resp = self.client.get(reverse("screen", args=[job.pk]), secure=True, HTTP_CF_IPCOUNTRY="GB")
        html = resp.content.decode()
        self.assertIn("The screen did not complete", html)
        self.assertIn("Ligandry could not prepare the 3D structure for that SMILES string.", html)

    def test_proxied_x_aw_country_regional_tags_and_stale_cookie(self):
        self.assertEqual(resolve_language(explicit="pt-PT", country="GB"), "pt-BR")
        self.assertEqual(resolve_language(explicit="en-US", country="BR"), "en-GB")
        self.assertEqual(resolve_language(country="XX", accept_language="pt_BR,en;q=0.5"), "pt-BR")

        # X-AW-Country from main gateway overrides Cloudflare Worker colo CF-IPCountry
        resp_pt = self.client.get(
            reverse("login"),
            secure=True,
            HTTP_X_AW_COUNTRY="PT",
            HTTP_CF_IPCOUNTRY="US",
            HTTP_ACCEPT_LANGUAGE="en-GB",
        )
        html_pt = resp_pt.content.decode()
        self.assertIn('<html lang="pt-BR">', html_pt)
        self.assertIn("Triagem molecular", html_pt)
        self.assertIn('meta name="description"', html_pt)

        # Explicit unknown X-AW-Country=XX ignores stale aw_country=BR cookie and CF-IPCountry=BR
        self.client.cookies["aw_country"] = "BR"
        resp_xx = self.client.get(
            reverse("login"),
            secure=True,
            HTTP_X_AW_COUNTRY="XX",
            HTTP_CF_IPCOUNTRY="BR",
            HTTP_ACCEPT_LANGUAGE="en-GB,en;q=0.9",
        )
        html_xx = resp_xx.content.decode()
        self.assertIn('<html lang="en-GB">', html_xx)
        self.assertIn("Molecular screening", html_xx)

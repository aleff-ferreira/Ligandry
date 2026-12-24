import csv
import time
from datetime import timedelta
from urllib.parse import parse_qsl, urlencode, urlsplit, urlunsplit

from django.conf import settings
from django.contrib.auth import login, logout
from django.contrib.auth.decorators import login_required
from django.contrib.auth.forms import AuthenticationForm
from django.core.paginator import Paginator
from django.db import IntegrityError, transaction
from django.http import Http404, HttpResponse, JsonResponse
from django.shortcuts import get_object_or_404, redirect, render
from django.utils import timezone
from django.utils.crypto import salted_hmac
from django.utils.http import url_has_allowed_host_and_scheme
from django.views.decorators.http import require_POST, require_http_methods, require_safe

from .docking import scene
from .forms import ScreenForm, SignupForm
from .i18n import (
    DEFAULT_FALLBACK_LANG,
    get_copy,
    molecule_label,
    normalize_lang,
    set_language_cookie,
    status_label,
    translate_job_error,
)
from .models import Attempts, Screen
from .queue import DAILY_LIMIT, QUEUE_LIMIT, worker_online


def _strip_lang_query(target):
    parts = urlsplit(target)
    kept = [(k, v) for k, v in parse_qsl(parts.query, keep_blank_values=True) if k.lower() != "lang"]
    return urlunsplit(("", "", parts.path, urlencode(kept), ""))


def admitted(request, action, maximum, seconds):
    # Cloudflared is the only public ingress. Local development shares a loopback bucket.
    address = request.META.get("HTTP_CF_CONNECTING_IP") or request.META.get("REMOTE_ADDR", "")
    window = int(time.time()) // seconds * seconds
    key = salted_hmac("ligandry-auth", f"{action}/{address}").hexdigest()
    with transaction.atomic():
        bucket, _ = Attempts.objects.get_or_create(key=key, defaults={"window": window})
        if bucket.window != window:
            bucket.window, bucket.count = window, 0
        if bucket.count >= maximum:
            return False
        bucket.count += 1
        bucket.save(update_fields=["count", "window"])
    return True


@require_POST
def set_language(request):
    lang = normalize_lang(request.POST.get("lang")) or DEFAULT_FALLBACK_LANG
    target = (request.POST.get("next") or "").strip()
    if target.startswith("/ligandry/") and url_has_allowed_host_and_scheme(target, {request.get_host()}):
        dest = _strip_lang_query(target)
    else:
        dest = "/ligandry/" if request.user.is_authenticated else "/ligandry/entrar/"
    response = redirect(dest)
    set_language_cookie(response, request, lang)
    return response


@require_http_methods(["GET", "HEAD", "POST"])
def access(request, register=False):
    destination = "workbench" if request.GET.get("next") == "/ligandry/workbench/" else "home"
    if request.user.is_authenticated:
        return redirect(destination)
    lang = getattr(request, "aw_lang", "pt-BR")
    copy = get_copy(lang)
    data = request.POST if request.method == "POST" else None
    form = SignupForm(data, lang=lang) if register else AuthenticationForm(request, data=data)
    status = 200
    if data is not None:
        if not admitted(
            request, "register" if register else "login", 5 if register else 25, 3600 if register else 900
        ):
            return render(request, "throttled.html", status=429)
        if form.is_valid():
            if register:
                user = form.save(commit=False)
                try:
                    with transaction.atomic():
                        user.save()
                except IntegrityError:
                    # Another request registered the same validated name.
                    if not type(user).objects.filter(username=user.username).exists():
                        raise
                    form.add_error("username", copy["err_username_taken"])
            else:
                user = form.get_user()
            if not form.errors:
                login(request, user)
                return redirect(destination)
        status = 400
    return render(request, "access.html", {"form": form, "register": register}, status=status)


@require_POST
def sign_out(request):
    logout(request)
    response = redirect("login")
    response.delete_cookie(settings.BENCH_COOKIE, path="/")
    response["Clear-Site-Data"] = '"cache", "storage"'
    return response


@login_required
@require_safe
def workbench(request):
    # Only the dedicated host may bridge the path-scoped pilot session to the native SPA.
    if request.get_host().split(":")[0] not in (settings.BENCH_HOST, "localhost", "127.0.0.1"):
        return redirect("https://" + settings.BENCH_HOST + "/ligandry/workbench/")
    response = redirect("/")
    response.set_cookie(settings.BENCH_COOKIE, request.session.session_key,
                        max_age=request.session.get_expiry_age(), secure=True, httponly=True, samesite="Lax")
    return response


@login_required
@require_http_methods(["GET", "HEAD", "POST"])
def home(request):
    lang = getattr(request, "aw_lang", "pt-BR")
    copy = get_copy(lang)
    form = ScreenForm(request.POST if request.method == "POST" else None, lang=lang)
    online = worker_online()
    status = 200
    if request.method == "POST" and form.is_valid():
        if not online:
            form.add_error(None, copy["err_station_offline"])
            status = 503
        else:
            with transaction.atomic():
                own = Screen.objects.filter(owner=request.user)
                previous = own.filter(submission=form.cleaned_data["submission"]).first()
                if previous:
                    return redirect("screen", pk=previous.pk)
                active = own.filter(status__in=["queued", "running"]).first()
                if active:
                    return redirect("screen", pk=active.pk)
                if own.filter(created__gte=timezone.now() - timedelta(hours=24)).count() >= DAILY_LIMIT:
                    form.add_error(None, copy["err_daily_limit"].format(daily=DAILY_LIMIT))
                    status = 429
                elif Screen.objects.filter(status="queued").count() >= QUEUE_LIMIT:
                    form.add_error(None, copy["err_queue_full"])
                    status = 429
                else:
                    job = Screen.objects.create(owner=request.user, **form.cleaned_data)
                    return redirect("screen", pk=job.pk)
    jobs = Paginator(Screen.objects.filter(owner=request.user).order_by("-created"), 12).get_page(
        request.GET.get("page")
    )
    for job in jobs:
        job.status_label = status_label(job.status, lang)
    return render(
        request,
        "home.html",
        {"form": form, "jobs": jobs, "online": online, "daily": DAILY_LIMIT},
        status=status,
    )


@login_required
@require_safe
def detail(request, pk):
    lang = getattr(request, "aw_lang", "pt-BR")
    job = get_object_or_404(Screen, pk=pk, owner=request.user)
    result = job.result
    display_rows = [
        {**row, "label": molecule_label(row.get("id"), row.get("label", ""), lang)}
        for row in result.get("rows", [])
    ]
    view_models = [{"label": row["label"], "model": row["model"]} for row in display_rows]
    pending = job.status in ("queued", "running")
    return render(
        request,
        "screen.html",
        {
            "job": job,
            "job_status_label": status_label(job.status, lang),
            "job_error_text": translate_job_error(job.error, lang),
            "result": result,
            "display_rows": display_rows,
            "view_models": view_models,
            "pending": pending,
            "offline": pending and not worker_online(),
        },
    )


@login_required
@require_safe
def download(request, pk, kind):
    job = get_object_or_404(Screen, pk=pk, owner=request.user, status=Screen.Status.DONE)
    if kind == "json":
        response = JsonResponse(
            {**job.result, "screen": str(pk), "smiles": job.smiles, "created": job.created.isoformat()},
            json_dumps_params={"indent": 2, "allow_nan": False},
        )
    elif kind == "csv":
        response = HttpResponse(content_type="text/csv; charset=utf-8")
        writer = csv.writer(response)
        writer.writerow(["molecule", "score_kcal_mol", "poses", "seed"])
        writer.writerows([row["label"], row["score"], row["poses"], job.seed] for row in job.result["rows"])
    else:
        row = next((row for row in job.result["rows"] if row["id"] + ".pdbqt" == kind), None)
        if not row:
            raise Http404
        response = HttpResponse(row["pdbqt"], content_type="chemical/x-pdbqt")
    filename = f"ligandry-{pk}.{kind}" if kind in ("json", "csv") else f"ligandry-{pk}-{kind}"
    response["Content-Disposition"] = f'attachment; filename="{filename}"'
    return response


@require_safe
def reference(request):
    return JsonResponse(scene())

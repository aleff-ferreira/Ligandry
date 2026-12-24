from django.http import HttpResponse, HttpResponsePermanentRedirect
from django.utils import translation
from django.utils.cache import patch_vary_headers

from .i18n import (
    django_lang_code,
    normalize_lang,
    resolve_request_language,
    set_language_cookie,
)


class PrivateResponse:
    def __init__(self, get_response):
        self.get_response = get_response

    def __call__(self, request):
        host = request.get_host().split(":")[0]
        if host not in {"localhost", "127.0.0.1"} and not request.is_secure():
            return HttpResponsePermanentRedirect("https://" + host + request.get_full_path())
        # Forms only. Reject large or multipart requests before Django parses an upload.
        if request.method == "POST" and request.content_type != "application/x-www-form-urlencoded":
            return HttpResponse(status=415)
        try:
            size = int(request.META.get("CONTENT_LENGTH") or 0)
        except ValueError:
            return HttpResponse(status=400)
        if size > 16 * 1024:
            return HttpResponse(status=413)
        lang = resolve_request_language(request)
        request.aw_lang = lang
        translation.activate(django_lang_code(lang))
        try:
            response = self.get_response(request)
        finally:
            translation.deactivate()
        if request.method in ("GET", "HEAD") and normalize_lang(request.GET.get("lang")):
            set_language_cookie(response, request, lang)
        patch_vary_headers(response, ("Accept-Language", "Cookie"))
        response["Cache-Control"] = "private, no-store, no-transform"
        response["X-Robots-Tag"] = "noindex, nofollow"
        response["Content-Security-Policy"] = (
            "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; "
            "object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'"
        )
        return response

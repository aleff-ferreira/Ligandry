from django.http import HttpResponse, HttpResponsePermanentRedirect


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
        response = self.get_response(request)
        response["Cache-Control"] = "private, no-store, no-transform"
        response["X-Robots-Tag"] = "noindex, nofollow"
        response["Content-Security-Policy"] = (
            "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; "
            "object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'"
        )
        return response

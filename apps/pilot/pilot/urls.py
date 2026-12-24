from django.shortcuts import redirect
from django.urls import path

from . import views

urlpatterns = [
    path("", lambda request: redirect("home")),
    path("ligandry/workbench/", views.workbench, name="workbench"),
    path("ligandry/", views.home, name="home"),
    path("ligandry/entrar/", views.access, name="login"),
    path("ligandry/cadastro/", views.access, {"register": True}, name="register"),
    path("ligandry/sair/", views.sign_out, name="logout"),
    path("ligandry/idioma/", views.set_language, name="set_language"),
    path("ligandry/referencia.json", views.reference, name="reference"),
    path("ligandry/triagens/<uuid:pk>/", views.detail, name="screen"),
    path("ligandry/triagens/<uuid:pk>/baixar/<str:kind>", views.download, name="download"),
]

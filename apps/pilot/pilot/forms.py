import secrets
import uuid

from django import forms
from django.contrib.auth.forms import UserCreationForm

from .example import MOLECULES


class SignupForm(UserCreationForm):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs)
        self.fields["username"].help_text = "Escolha um nome de usuário para entrar novamente."
        self.fields["password1"].help_text = "Use pelo menos 12 caracteres."
        self.fields["password2"].help_text = ""


class ScreenForm(forms.Form):
    submission = forms.UUIDField(initial=uuid.uuid4, widget=forms.HiddenInput)
    molecules = forms.MultipleChoiceField(
        label="Biblioteca de teste",
        required=False,
        choices=[(k, v[0]) for k, v in MOLECULES.items()],
        widget=forms.CheckboxSelectMultiple,
        initial=list(MOLECULES),
    )
    smiles = forms.CharField(
        label="Sua molécula em SMILES (opcional)",
        required=False,
        max_length=180,
        widget=forms.TextInput(
            attrs={"placeholder": "Ex. CCO", "spellcheck": "false", "autocomplete": "off"}
        ),
    )
    seed = forms.IntegerField(
        label="Semente aleatória",
        min_value=1,
        max_value=2_147_483_647,
        initial=lambda: secrets.randbelow(2_147_483_647) + 1,
    )

    def clean(self):
        data = super().clean()
        data["molecules"] = list(dict.fromkeys(data.get("molecules", [])))
        smiles = data.get("smiles", "")
        if not data["molecules"] and not smiles:
            raise forms.ValidationError("Selecione uma molécula ou informe um SMILES.")
        if smiles and (not smiles.isascii() or any(c.isspace() for c in smiles)):
            self.add_error("smiles", "Informe um único SMILES, sem espaços.")
        return data

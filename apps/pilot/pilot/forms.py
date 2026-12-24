import secrets
import uuid

from django import forms
from django.contrib.auth.forms import UserCreationForm

from .example import MOLECULES
from .i18n import get_copy, molecule_label


class SignupForm(UserCreationForm):
    def __init__(self, *args, lang="pt-BR", **kwargs):
        super().__init__(*args, **kwargs)
        copy = get_copy(lang)
        self.fields["username"].help_text = copy["signup_username_help"]
        self.fields["password1"].help_text = copy["signup_password1_help"]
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

    def __init__(self, *args, lang="pt-BR", **kwargs):
        super().__init__(*args, **kwargs)
        self.aw_lang = lang
        copy = get_copy(lang)
        self.fields["molecules"].label = copy["form_molecules_label"]
        self.fields["molecules"].choices = [
            (k, molecule_label(k, v[0], lang)) for k, v in MOLECULES.items()
        ]
        self.fields["smiles"].label = copy["form_smiles_label"]
        self.fields["smiles"].widget.attrs["placeholder"] = copy["form_smiles_placeholder"]
        self.fields["seed"].label = copy["form_seed_label"]

    def clean(self):
        data = super().clean()
        copy = get_copy(self.aw_lang)
        data["molecules"] = list(dict.fromkeys(data.get("molecules", [])))
        smiles = data.get("smiles", "")
        if not data["molecules"] and not smiles:
            raise forms.ValidationError(copy["form_empty_error"])
        if smiles and (not smiles.isascii() or any(c.isspace() for c in smiles)):
            self.add_error("smiles", copy["form_smiles_error"])
        return data

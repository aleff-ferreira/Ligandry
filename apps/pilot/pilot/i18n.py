"""Language detection, switching, and pt-BR / en-GB copy for the Ligandry pilot."""

import re

LUSOPHONE_COUNTRIES = frozenset({"BR", "PT", "AO", "MZ", "CV", "GW", "ST", "TL", "GQ", "MO"})
DEFAULT_FALLBACK_LANG = "en-GB"

_COUNTRY_RE = re.compile(r"^[A-Z]{2}$")
_UNKNOWN_COUNTRIES = frozenset({"XX", "T1"})


def normalize_lang(raw):
    if not raw or not isinstance(raw, str):
        return None
    val = raw.strip().lower().replace("_", "-")
    if val == "pt" or val.startswith("pt-"):
        return "pt-BR"
    if val == "en" or val.startswith("en-"):
        return "en-GB"
    return None


def normalize_country(raw):
    if not raw or not isinstance(raw, str):
        return None
    code = raw.strip().upper()
    if not _COUNTRY_RE.match(code) or code in _UNKNOWN_COUNTRIES:
        return None
    return code


def lang_from_browser(accept_language):
    if not accept_language or not isinstance(accept_language, str):
        return DEFAULT_FALLBACK_LANG
    weighted = []
    for idx, part in enumerate(accept_language.split(",")):
        piece = part.strip()
        if not piece:
            continue
        segments = [s.strip() for s in piece.split(";")]
        tag = segments[0].lower().replace("_", "-")
        q = 1.0
        for seg in segments[1:]:
            if seg.lower().startswith("q="):
                try:
                    parsed = float(seg[2:])
                except ValueError:
                    parsed = 0.0
                if 0.0 <= parsed <= 1.0:
                    q = parsed
                else:
                    q = 0.0
        if q > 0.0:
            weighted.append((tag, q, idx))
    weighted.sort(key=lambda item: (-item[1], item[2]))
    for tag, _, _ in weighted:
        if tag == "pt" or tag.startswith("pt-"):
            return "pt-BR"
        if tag == "en" or tag.startswith("en-"):
            return "en-GB"
    return DEFAULT_FALLBACK_LANG


def resolve_language(explicit=None, country=None, accept_language=None):
    exp = normalize_lang(explicit)
    if exp:
        return exp
    cc = normalize_country(country)
    if cc:
        return "pt-BR" if cc in LUSOPHONE_COUNTRIES else "en-GB"
    return lang_from_browser(accept_language)


def resolve_request_language(request):
    explicit = (
        normalize_lang(request.GET.get("lang"))
        or normalize_lang(request.COOKIES.get("aw_lang"))
    )
    if "HTTP_X_AW_COUNTRY" in request.META:
        country = normalize_country(request.META.get("HTTP_X_AW_COUNTRY"))
    elif "HTTP_CF_IPCOUNTRY" in request.META:
        country = normalize_country(request.META.get("HTTP_CF_IPCOUNTRY"))
    else:
        country = normalize_country(request.COOKIES.get("aw_country"))
    accept = request.META.get("HTTP_ACCEPT_LANGUAGE", "")
    return resolve_language(explicit=explicit, country=country, accept_language=accept)


def set_language_cookie(response, request, lang):
    canonical = normalize_lang(lang) or DEFAULT_FALLBACK_LANG
    host = (request.get_host() or "").split(":")[0].lower()
    domain = ".amazoniaworks.com" if (host == "amazoniaworks.com" or host.endswith(".amazoniaworks.com")) else None
    response.set_cookie(
        "aw_lang",
        canonical,
        max_age=31536000,
        path="/",
        domain=domain,
        secure=request.is_secure(),
        httponly=False,
        samesite="Lax",
    )


def django_lang_code(lang):
    return "en-gb" if lang == "en-GB" else "pt-br"


MOLECULE_LABELS = {
    "pt-BR": {
        "biotin": "D-biotina",
        "caffeine": "Cafeína",
        "nicotinamide": "Nicotinamida",
        "custom": "Molécula enviada",
    },
    "en-GB": {
        "biotin": "D-biotin",
        "caffeine": "Caffeine",
        "nicotinamide": "Nicotinamide",
        "custom": "Submitted molecule",
    },
}

STATUS_LABELS = {
    "pt-BR": {
        "awaiting": "Aguardando aprovação",
        "queued": "Na fila",
        "running": "Em execução",
        "done": "Concluída",
        "failed": "Falhou",
    },
    "en-GB": {
        "awaiting": "Awaiting approval",
        "queued": "Queued",
        "running": "Running",
        "done": "Completed",
        "failed": "Failed",
    },
}

JOB_ERROR_EN = {
    "Revise o SMILES. Use uma molécula orgânica com 2 a 50 átomos pesados e até 12 ligações rotacionáveis.":
        "Check your SMILES string. Use an organic molecule with 2 to 50 heavy atoms and up to 12 rotatable bonds.",
    "O Ligandry não conseguiu preparar a estrutura 3D desse SMILES.":
        "Ligandry could not prepare the 3D structure for that SMILES string.",
    "A execução foi interrompida. Nenhuma nova tentativa foi enviada.":
        "The run was interrupted. No retry was sent.",
    "O motor não concluiu a triagem. Tente novamente.":
        "The engine did not complete the screen. Please try again.",
}

COPY = {
    "pt-BR": {
        "meta_description": "Ligandry — piloto de triagem molecular e ancoragem com AutoDock-GPU no sítio de ligação da biotina na estreptavidina (PDB 1STP).",
        "lang_switcher_aria": "Escolher idioma",
        "nav_logout": "Sair",
        "footer_pdb": "Estrutura 1STP · RCSB PDB ↗",
        "footer_tag": "Ligandry · Piloto de pesquisa",
        "access_title_register": "Criar conta",
        "access_title_login": "Entrar",
        "access_h1": "Triagem molecular",
        "access_lead": "Envie seu receptor e seus ligantes ou experimente o exemplo da biotina. Um operador analisa cada pedido antes da execução. Use dados de teste sem informações confidenciais.",
        "access_panel_register": "Crie sua conta",
        "access_panel_login": "Entre no Ligandry",
        "access_desc_register": "Cadastre-se para solicitar triagens e consultar os resultados. Envie até 16 MiB por vez.",
        "access_desc_login": "Acesse suas triagens com seu usuário de teste.",
        "access_submit_register": "Criar conta",
        "access_submit_login": "Entrar",
        "access_storage_note": "Seu acesso usa cookies. A fila pode enviar os dados do cálculo por conexão criptografada a outra estação. A estação guarda o cadastro, mantém os resultados do exemplo por 30 dias e apaga os arquivos da bancada completa após 30 dias de inatividade. Use apenas dados de teste não confidenciais.",
        "access_have_account": "Já tem uma conta?",
        "access_first_visit": "Primeiro acesso?",
        "home_title": "Minha bancada",
        "home_h1": "Minha bancada",
        "full_title": "Ligandry · Bancada completa",
        "device_label": "Máquina e GPU",
        "device_auto": "Automática · próxima GPU disponível",
        "device_any": "Qualquer GPU disponível",
        "device_busy": "A GPU escolhida está indisponível. Selecione outra ou aguarde.",
        "submit_approval": "Enviar para aprovação",
        "approval_hint": "Aprovação obrigatória antes da execução.",
        "full_lead": "Envie seu receptor e seus ligantes, defina a região e compare poses em 3D. Interface em inglês. As execuções de participantes aguardam aprovação do operador. A bancada pode enviar os dados por conexão criptografada a uma estação de cálculo. Até 16 MiB por envio e 2 GiB por conta. Os arquivos expiram após 30 dias de inatividade. Use apenas dados de teste não confidenciais.",
        "full_open": "Abrir bancada completa",
        "home_station_online": "Estação online",
        "home_station_offline": "Estação offline",
        "home_new_screen": "Nova triagem",
        "home_new_lead": "Escolha os ligantes para testar no sítio da biotina, na estreptavidina.",
        "home_smiles_help": "Uma estrutura, até 50 átomos pesados e 12 ligações rotacionáveis.",
        "home_submit": "Executar triagem",
        "home_offline_note": "A estação está offline. Atualize a página para verificar.",
        "home_target_h2": "Estreptavidina",
        "home_target_dt": "Alvo",
        "home_target_dd": "Tetrâmero · PDB 1STP",
        "home_engine_dt": "Motor",
        "home_engine_dd": "AutoDock-GPU · 10 buscas por molécula",
        "home_history_h2": "Minhas triagens",
        "home_history_empty": "Suas triagens aparecerão aqui após a primeira execução.",
        "home_retention_prefix": "Resultados privados por 30 dias.",
        "home_pagination_aria": "Páginas de triagens",
        "home_newer": "Mais recentes",
        "home_older": "Mais antigas",
        "screen_title": "Resultado da triagem",
        "screen_back": "← Minha bancada",
        "screen_h1": "Resultado da triagem",
        "screen_offline_h2": "Estação offline",
        "screen_awaiting_h2": "Aguardando aprovação",
        "screen_awaiting_p": "O operador da estação analisa cada triagem antes que ela comece. Esta página atualiza sozinha quando houver uma decisão.",
        "screen_queued_h2": "Aguardando a estação",
        "screen_running_h2": "Calculando poses",
        "screen_offline_p": "A estação está desconectada. Consulte o estado da triagem quando ela voltar.",
        "screen_pending_p": "Esta página atualiza automaticamente. Você também pode acompanhar a triagem na sua bancada.",
        "screen_failed_h2": "A triagem não foi concluída",
        "screen_back_bench": "Voltar à bancada",
        "screen_ranking_h2": "Classificação",
        "screen_ranking_note": "O menor escore indica a pose mais favorável no modelo. A afinidade experimental requer medição em laboratório.",
        "screen_col_molecule": "Molécula",
        "screen_col_score": "Escore",
        "screen_col_pose": "Pose",
        "screen_dl_csv": "Baixar tabela CSV",
        "screen_dl_json": "Baixar registro JSON",
        "screen_pose_h2": "Pose no sítio",
        "screen_pose_label": "Molécula",
        "screen_record_h2": "Registro da execução",
        "screen_dt_engine": "Motor",
        "screen_dt_device": "Dispositivo",
        "screen_device_unknown": "Não informado pelo motor",
        "screen_dt_seed": "Semente",
        "screen_dt_time": "Tempo na estação",
        "viewer_top_calc": "Pose calculada",
        "viewer_top_cryst": "Estrutura cristalográfica",
        "viewer_svg_aria": "Vista tridimensional do ligante no sítio de ligação da estreptavidina",
        "viewer_default_label": "Biotina · estreptavidina",
        "viewer_bonds": "Átomos pesados · ligações inferidas",
        "viewer_turn_left": "Girar para a esquerda",
        "viewer_turn_right": "Girar para a direita",
        "viewer_noscript": "A visualização interativa requer JavaScript. As coordenadas de cada pose estão disponíveis em PDBQT nos resultados.",
        "throttled_title": "Muitas tentativas",
        "throttled_h1": "Muitas tentativas",
        "throttled_body": "Aguarde antes de tentar novamente.",
        "throttled_back": "Voltar ao acesso",
        "signup_username_help": "Escolha um nome de usuário para entrar novamente.",
        "signup_password1_help": "Use pelo menos 12 caracteres.",
        "form_molecules_label": "Biblioteca de teste",
        "form_smiles_label": "Sua molécula em SMILES (opcional)",
        "form_smiles_placeholder": "Ex. CCO",
        "form_seed_label": "Semente aleatória",
        "form_empty_error": "Selecione uma molécula ou informe um SMILES.",
        "form_smiles_error": "Informe um único SMILES, sem espaços.",
        "err_username_taken": "Esse nome de usuário já está em uso.",
        "err_station_offline": "A estação está offline. Tente novamente quando ela voltar.",
    },
    "en-GB": {
        "meta_description": "Ligandry — molecular screening and AutoDock-GPU docking pilot in the biotin binding site of streptavidin (PDB 1STP).",
        "lang_switcher_aria": "Choose language",
        "nav_logout": "Sign out",
        "footer_pdb": "Structure 1STP · RCSB PDB ↗",
        "footer_tag": "Ligandry · Research pilot",
        "access_title_register": "Create account",
        "access_title_login": "Sign in",
        "access_h1": "Molecular screening",
        "access_lead": "Upload your receptor and ligands or try the biotin example. An operator reviews each request before it runs. Use non-confidential test data.",
        "access_panel_register": "Create your account",
        "access_panel_login": "Sign in to Ligandry",
        "access_desc_register": "Register to submit screens and view your results. Upload up to 16 MiB at a time.",
        "access_desc_login": "Access your screens with your pilot username.",
        "access_submit_register": "Create account",
        "access_submit_login": "Sign in",
        "access_storage_note": "Your session uses cookies. The queue may send job inputs over an encrypted connection to another workstation. The workstation stores your account, retains example results for 30 days and deletes full workbench files after 30 days of inactivity. Use only non-confidential test data.",
        "access_have_account": "Already have an account?",
        "access_first_visit": "First visit?",
        "home_title": "My workbench",
        "home_h1": "My workbench",
        "full_title": "Ligandry · Full workbench",
        "device_label": "Workstation and GPU",
        "device_auto": "Automatic · next available GPU",
        "device_any": "Any available GPU",
        "device_busy": "The selected GPU is unavailable. Choose another or wait until it is free.",
        "submit_approval": "Submit for approval",
        "approval_hint": "Tester jobs wait for an operator before running.",
        "full_lead": "Upload your receptor and ligands, set the search box and compare poses in 3D. Tester submissions require operator approval. Inputs may travel over an encrypted connection to a compute workstation. Upload up to 16 MiB at a time. Each account has 2 GiB of workspace storage. Files expire after 30 days of inactivity. Use non-confidential test data only.",
        "full_open": "Open full workbench",
        "home_station_online": "Workstation online",
        "home_station_offline": "Workstation offline",
        "home_new_screen": "New screen",
        "home_new_lead": "Choose ligands to test in the biotin binding site of streptavidin.",
        "home_smiles_help": "One structure, up to 50 heavy atoms and 12 rotatable bonds.",
        "home_submit": "Run screen",
        "home_offline_note": "The workstation is offline. Refresh the page to check again.",
        "home_target_h2": "Streptavidin",
        "home_target_dt": "Target",
        "home_target_dd": "Tetramer · PDB 1STP",
        "home_engine_dt": "Engine",
        "home_engine_dd": "AutoDock-GPU · 10 runs per molecule",
        "home_history_h2": "My screens",
        "home_history_empty": "Your screens will appear here after your first run.",
        "home_retention_prefix": "Private results kept for 30 days.",
        "home_pagination_aria": "Screen history pages",
        "home_newer": "Newer",
        "home_older": "Older",
        "screen_title": "Screen result",
        "screen_back": "← My workbench",
        "screen_h1": "Screen result",
        "screen_offline_h2": "Workstation offline",
        "screen_awaiting_h2": "Awaiting approval",
        "screen_awaiting_p": "The workstation's operator looks at every screen before it starts. This page refreshes by itself when a decision is made.",
        "screen_queued_h2": "Waiting for workstation",
        "screen_running_h2": "Computing poses",
        "screen_offline_p": "The workstation is offline. Check the status of your screen when it reconnects.",
        "screen_pending_p": "This page refreshes automatically. You can also track the screen from your workbench.",
        "screen_failed_h2": "The screen did not complete",
        "screen_back_bench": "Back to workbench",
        "screen_ranking_h2": "Ranking",
        "screen_ranking_note": "A lower score indicates a more favourable pose in the model. Experimental affinity requires laboratory measurement.",
        "screen_col_molecule": "Molecule",
        "screen_col_score": "Score",
        "screen_col_pose": "Pose",
        "screen_dl_csv": "Download CSV table",
        "screen_dl_json": "Download JSON record",
        "screen_pose_h2": "Pose in binding site",
        "screen_pose_label": "Molecule",
        "screen_record_h2": "Execution record",
        "screen_dt_engine": "Engine",
        "screen_dt_device": "Device",
        "screen_device_unknown": "Not reported by the engine",
        "screen_dt_seed": "Seed",
        "screen_dt_time": "Workstation time",
        "viewer_top_calc": "Calculated pose",
        "viewer_top_cryst": "Crystallographic structure",
        "viewer_svg_aria": "Three-dimensional view of the ligand in the streptavidin binding site",
        "viewer_default_label": "Biotin · streptavidin",
        "viewer_bonds": "Heavy atoms · inferred bonds",
        "viewer_turn_left": "Rotate left",
        "viewer_turn_right": "Rotate right",
        "viewer_noscript": "Interactive visualisation requires JavaScript. Pose coordinates are available as PDBQT files in the results.",
        "throttled_title": "Too many attempts",
        "throttled_h1": "Too many attempts",
        "throttled_body": "Please wait before trying again.",
        "throttled_back": "Back to sign in",
        "signup_username_help": "Choose a username to sign in again.",
        "signup_password1_help": "Use at least 12 characters.",
        "form_molecules_label": "Reference library",
        "form_smiles_label": "Your molecule in SMILES (optional)",
        "form_smiles_placeholder": "e.g. CCO",
        "form_seed_label": "Random seed",
        "form_empty_error": "Select a molecule or enter a SMILES string.",
        "form_smiles_error": "Enter a single SMILES string without spaces.",
        "err_username_taken": "That username is already in use.",
        "err_station_offline": "The workstation is offline. Please try again when it returns.",
    },
}


def get_copy(lang):
    return COPY["en-GB"] if lang == "en-GB" else COPY["pt-BR"]


def molecule_label(key, fallback, lang):
    table = MOLECULE_LABELS["en-GB"] if lang == "en-GB" else MOLECULE_LABELS["pt-BR"]
    return table.get(key, fallback)


def status_label(status_code, lang):
    table = STATUS_LABELS["en-GB"] if lang == "en-GB" else STATUS_LABELS["pt-BR"]
    return table.get(status_code, status_code)


def translate_job_error(error_text, lang):
    if lang == "en-GB" and error_text in JOB_ERROR_EN:
        return JOB_ERROR_EN[error_text]
    return error_text


def i18n_context(request):
    lang = getattr(request, "aw_lang", None) or resolve_request_language(request)
    return {
        "aw_lang": lang,
        "i18n": get_copy(lang),
    }

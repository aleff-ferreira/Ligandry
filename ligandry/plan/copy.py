"""Final product copy of the flexibility model (UX_SPEC 5.3, 5.4, 5.7, 5.11), in one place.

Every string the planner shows a person comes from here, so the message catalogue (B6's `GET /api/messages`) can serve
the same text and no sentence lives in a component. Placeholders are filled with `str.format`.
"""

from __future__ import annotations

REASONS = {                                   # code -> (title, explanation, who can change it)
    "rotatable": ("Free bond", "This bond turns. The engine searches its angle.", "freeze this bond; freeze every bond like it"),
    "polar_h": ("OH, NH or SH hydrogen", "Turns a hydrogen on an O-H, N-H or S-H group. No heavy atom moves; it costs search "
                "time and {per_bond} kcal/mol.", "freeze all polar-H rotors"),
    "symmetric_top": ("Symmetric group", "Spins a CF3-like top. Turning it changes nothing physical, but it counts as a free bond.",
                      "freeze all symmetric tops"),
    "ester": ("Ester", "An ester bond. Meeko lets it turn; some people prefer it fixed.", "freeze all esters"),
    "released_amide": ("Proline-like amide", "Both cis and trans are allowed for this amide, like proline in a peptide.", "none"),
    "ring_opened": ("Opened ring bond", "This ring bond became free because another bond in the ring was cut.", "Large rings: keep fixed"),
    "cut": ("Cut bond", "The bond Ligandry cut to open this ring. Two glue atoms keep the ring closed.", "Large rings: keep fixed"),
    "order": ("Double, triple or aromatic bond", "These bonds cannot twist.", "never"),
    "ring": ("Small ring", "Rings of fewer than 7 atoms keep their shape. Chair and boat shapes are not sampled.",
             "Expert: open ordinary rings"),
    "macro_rigid/no_cc_bond": ("Large ring kept fixed", "No single carbon-carbon bond in this ring could be cut open. It stays "
                               "fixed in every engine.", "Allow cutting aromatic bonds"),
    "macro_rigid/rigid_macrocycles": ("Large ring kept fixed (by you)", "You asked to keep large rings fixed.", "Large rings: open"),
    "macro_rigid/too_large": ("Ring too large", "Rings bigger than 33 atoms are not opened.", "Expert"),
    "macro_rigid/max_breaks": ("Large ring kept fixed", "Meeko opens at most four rings per molecule; this one was left closed.",
                               "Expert"),
    "amide": ("Amide", "The C-N bond is planar and partly double (amide, thioamide, urea, amidine, guanidine). It is held "
              "still unless you let amides rotate.", "Amide bonds: rotate"),
    "linear": ("Next to a triple bond", "Rotating this changes nothing.", "never"),
    "terminal": ("Rotates nothing", "Only one atom hangs off this bond.", "never"),
    "user": ("Fixed by you", "You froze this bond.", "un-freeze"),
    "user/rigid_mode": ("Rigid body (your choice)", "The molecule is docked as one fixed piece because you chose that.",
                        "Switch back to flexible"),
}

FLAGS = {                                     # flag -> (severity, final text)
    "RIGID_BODY": ("block", "This molecule has {n} bonds that could twist, but its prepared file lets none of them move. It would "
                   "be docked as one rigid piece. This usually means the file was made with a converter set to rigid."),
    "SUPPLIED_FILE_UNAUDITED": ("warn", "This file was prepared elsewhere, so Ligandry can only read what is in it: {n} free bonds."),
    "SUPPLIED_FILE_UNAUDITED/with_smiles": ("warn", "Your structure suggests {m} can twist."),
    "SUPPLIED_FILE_UNAUDITED/no_smiles": ("warn", "A rigid molecule and a naturally rigid one look the same here."),
    "OVER_LIMIT": ("block", "{n} free bonds is more than {engine} accepts on this computer ({limit}, checked {date})."),
    "OVER_LIMIT/atoms": ("block", "{n} atoms is more than {engine} accepts on this computer ({limit}, checked {date})."),
    "OVER_LIMIT/atom_types": ("block", "{n} atom types is more than {engine} accepts on this computer ({limit}, checked {date})."),
    "ENGINE_CANNOT_HONOUR/rings": ("block", "{engine} cannot open large rings: this ring will be fixed in {engine}."),
    "ENGINE_CANNOT_HONOUR/internal": ("block", "{engine} decides how the molecule moves; a rigid body or frozen bonds cannot be requested."),
    "MACRO_KEPT_RIGID": ("warn", "This {n}-atom ring has no carbon-carbon single bond to cut, so it stays fixed."),
    "MACRO_KEPT_RIGID/too_large": ("warn", "A ring of {n} atoms is over the limit of {max}."),
    "TORSDOF_MISMATCH": ("info", "Ligandry counts {n} free bonds, the number the engine will read. Meeko's older figure, {m}, ignores ring bonds."),
    "AMIDES_FLEXIBLE": ("warn", "Amide rotation is on for this molecule. Real amides are planar."),
    "FREEZE_NOOP": ("warn", "Your freeze rule matched no bond in this molecule."),
    "FREEZE_NOOP/already_frozen": ("warn", "These bonds were already frozen."),
    "HIGH_TORSIONS": ("warn", "More than {caution} free bonds: scores can move more than 1 kcal/mol between seeds."),
    # measured at 20 runs on single peptides (engine-params.md 3.1.3): what a preset that runs another number of runs does there is not (`cause` says so)
    "ADG-TORS-UNRELIABLE": ("warn", "At 20 runs a molecule this size took 20 to 100 s and the search got under 7% of the evaluations it asks for."),
    "PENALTY": ("info", "AutoDock adds +{total} kcal/mol for these {n} free bonds."),
    "UNEXPLAINED_FREEZE": ("fail", "A rotatable bond was left fixed and no rule explains it. This molecule was not prepared, "
                           "rather than prepared with a hidden constraint."),
    "ENGINE_DISAGREES": ("invalid", "The engine used {engine_count} free bonds; Ligandry wrote {written}. This score is not valid."),
    "FROZEN_MOVED": ("invalid", "A bond declared frozen changed by {degrees} degrees across poses. This score is not valid."),
}
PENALTY_FLAG_KCAL = 3.0                        # PENALTY is raised as a flag above this torsional term (flexibility.md 6.7)

RIGID_ACK = {                                 # the acknowledgement dialog (5.4); text_version RIGID_ACK_TEXT_VERSION
    "title": "Dock {n} molecules as rigid bodies?",
    "body": "Each molecule will be docked as one fixed piece, in the shape it has in the starting 3D. Nothing bends during the "
            "search, AutoDock's torsional term will be 0, and the scores cannot be compared with screens where molecules can "
            "bend. Every result from this screen will carry the tag \"Rigid body (your choice)\".",
    "fit": "This suits fragments and molecules you have already placed. For flexible molecules it answers a different, easier question.",
    "reason": "Reason (saved with the screen, optional):",
    "checkbox": "I understand that scores from this screen are not comparable with flexible screens.",
    "safe": "Keep bonds free (recommended)",
    "confirm": "Dock {n} molecules as rigid bodies",
}

MODES = {
    "flexible": ("Let every free bond move", "Every bond that can twist may twist, except those chemistry keeps still (double, "
                 "aromatic, ring and amide bonds)."),
    "custom": ("Keep some bonds fixed", "Start flexible, then freeze the bonds you choose."),
    "rigid": ("Rigid body (your choice)", "Not recommended for screening"),
}

NOT_SAMPLED = ("What these engines do not explore. One starting shape per molecule. Ring shapes (chair or boat, sugar and "
               "proline puckers), cis or trans amides, E or Z double bonds, stereocentres, tautomers and protonation stay "
               "exactly as built. The protein does not move (unless stated above). Docking is random: the same molecule can "
               "move about 1 kcal/mol between seeds at 20 runs, and up to 2.3 was measured for a 26-bond peptide.")

ENGINE_SENTENCES = {                          # (protein line, molecule line), UX_SPEC 4.4
    "autodock-gpu": ("The protein is held rigid.", "The molecule's free bonds are searched."),
    "gnina": ("The protein is held rigid (flexible side chains: none).",
              "The molecule's rotatable bonds are searched; a neural network re-scores the poses. Given an SDF, GNINA decides "
              "which bonds rotate."),
    "vina-gpu": ("The protein is held rigid.", "The molecule's free bonds are searched."),
    "boltz2": ("The protein and the molecule are both predicted from sequence and structure.",
               "There is no box and no flexibility setting."),
    "dynamicbind": ("The protein is allowed to move.", "The molecule is placed anywhere on the protein (no box)."),
    "cellgemma": ("The protein is not used.", "The molecule is read as a SMILES string: no structure, box or pose is made."),
}
GNINA_SDF_NOTE = ("GNINA reads the SDF and decides its own rotatable bonds, so its count here is an estimate. "
                  "Use the prepared PDBQT for GNINA makes its free bonds equal this audit.")
PROTEIN_RIGID = "The protein is held rigid."
PROTEIN_NOT_USED = "The protein is not used."
SAMPLED_AUDIT = "We checked a stratified sample of {audited} of {of} molecules (seed {seed}). The rest are checked as they are prepared."
REMAINDER_QUESTION = "Molecules that turn out to exceed {engines}'s limit of {limit} free bonds:"
WORKER_FAILED = "Could not be prepared: {reason}"
NO_ESTIMATE = "No estimate yet. The first batch will tell us."

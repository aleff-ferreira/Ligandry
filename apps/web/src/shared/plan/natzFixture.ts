// The NA-TZ part of the Plan a live Ligandry backend computes (ligandry/plan/metals.py, API_CONTRACT 5.9a) for the real SC-74020 hydroxamate control on the
// real 1HOV AutoDock4Zn maps (tests/test_plan_natz.py, tests/natz_data.py): the notices `ADG-NA-TZ` (with its apply fixes) and `ADG-NA-TZ-RETYPED`, the blocker
// `E_NA_RETYPE_STALE` and `plan.na_tz`, in four states of the draft's answer. The fields are the server's own, in its own shape (`count` and `ligands` of the
// notice are not in the generated schema yet), so a page that reads another shape fails here (F330).
import type { Plan } from '../api';
import { planDoc } from './fixtures';

const REAL = {
  "open": {
    "can_start": true,
    "blockers": [],
    "notices": [
      {
        "id": "ADG-NA-TZ:fakeadg",
        "code": "ADG-NA-TZ",
        "severity": "heads_up",
        "title": "1 of 1 molecules checked has a nitrogen typed NA that this zinc grid draws onto a TZ pseudo-atom.",
        "cause": "The AutoDock4Zn maps rely on an NA-TZ pair term (0.25 Å, 23.2135 kcal/mol: about -3.9 kcal/mol per atom at its best). Meeko types tertiary-amine and sulfonamide nitrogens NA, like aromatic ring nitrogens, and the term rewards every one of them far more than an oxygen that coordinates the zinc, about -0.6 kcal/mol.",
        "effect": "A pose can score well by putting such a nitrogen on the zinc instead of binding the way the molecule would. The results flag every top pose with an NA atom within 1 Å of a TZ atom. Retyping an atom from NA to N is a diagnostic: it removes this capture and does not by itself make a pose right. Nothing is retyped unless you choose it, and a choice is written in the plan and in the Methods text.",
        "raw": null,
        "subject": {
          "kind": "engine",
          "id": "fakeadg"
        },
        "fixes": [
          {
            "id": "retype_na",
            "label": "Retype 2 tertiary-amine and sulfonamide nitrogens in 1 molecules to N",
            "kind": "apply",
            "patch": [
              {
                "op": "add",
                "path": "/molecules/retype_rule",
                "value": "recommended"
              }
            ],
            "to": null,
            "command": null,
            "check_ids": null,
            "component": null
          },
          {
            "id": "retype_na:sc74020_init",
            "label": "Retype atom 25, atom 28 of sc74020_init to N",
            "kind": "apply",
            "patch": [
              {
                "op": "add",
                "path": "/molecules/retype",
                "value": {
                  "sc74020_init": [
                    25,
                    28
                  ]
                }
              }
            ],
            "to": null,
            "command": null,
            "check_ids": null,
            "component": null
          }
        ],
        "evidence": "measured_here",
        "persistent": true,
        "group": "ADG-NA-TZ",
        "count": 1,
        "ligands": [
          "sc74020_init"
        ]
      }
    ],
    "na_tz": {
      "engines": [
        "fakeadg"
      ],
      "zinc_model": {
        "source": "maps_gpf",
        "receptor": "1hov_m01_tz.pdbqt",
        "gpf": "1hov_m01_tz.gpf",
        "tz_atoms": 1,
        "na_tz": {
          "r_A": 0.25,
          "epsilon_kcal_mol": 23.2135,
          "well_kcal_mol": -3.86
        },
        "oxygen_zn": {
          "r_A": 2.1,
          "epsilon_kcal_mol": 3.8453,
          "well_kcal_mol": -0.64
        }
      },
      "checked": 1,
      "total": 1,
      "with_na": 1,
      "atoms": 2,
      "molecules": [
        {
          "ligand": "sc74020_init",
          "atoms": [
            {
              "serial": 25,
              "name": "N",
              "kind": "sulfonamide",
              "label": "sulfonamide nitrogen",
              "neighbours": [
                "S22",
                "C26",
                "C34"
              ],
              "recommended": true,
              "retype": false
            },
            {
              "serial": 28,
              "name": "N",
              "kind": "tertiary_amine",
              "label": "tertiary amine nitrogen",
              "neighbours": [
                "C27",
                "C29",
                "C30"
              ],
              "recommended": true,
              "retype": false
            }
          ]
        }
      ],
      "truncated": false,
      "maps_have_n": true,
      "retype": {
        "molecules": 0,
        "atoms": 0,
        "rule": null,
        "sha256": null,
        "entries": []
      }
    }
  },
  "rule": {
    "can_start": true,
    "blockers": [],
    "notices": [
      {
        "id": "ADG-NA-TZ-RETYPED:fakeadg",
        "code": "ADG-NA-TZ-RETYPED",
        "severity": "info",
        "title": "2 nitrogen atoms in 1 molecules are retyped from NA to N (your choice).",
        "cause": "The AutoDock4Zn maps rely on an NA-TZ pair term (0.25 Å, 23.2135 kcal/mol: about -3.9 kcal/mol per atom at its best); an atom typed N has no such term.",
        "effect": "Retyping is a diagnostic: it removes the capture and does not by itself make a pose right. The change is written in the plan and in the Methods text. An atom that can bind zinc, such as an azole nitrogen, is retyped only if you chose it.",
        "raw": null,
        "subject": {
          "kind": "engine",
          "id": "fakeadg"
        },
        "fixes": [],
        "evidence": "measured_here",
        "persistent": true,
        "group": "ADG-NA-TZ-RETYPED",
        "count": 1,
        "ligands": [
          "sc74020_init"
        ]
      }
    ],
    "na_tz": {
      "engines": [
        "fakeadg"
      ],
      "zinc_model": {
        "source": "maps_gpf",
        "receptor": "1hov_m01_tz.pdbqt",
        "gpf": "1hov_m01_tz.gpf",
        "tz_atoms": 1,
        "na_tz": {
          "r_A": 0.25,
          "epsilon_kcal_mol": 23.2135,
          "well_kcal_mol": -3.86
        },
        "oxygen_zn": {
          "r_A": 2.1,
          "epsilon_kcal_mol": 3.8453,
          "well_kcal_mol": -0.64
        }
      },
      "checked": 1,
      "total": 1,
      "with_na": 1,
      "atoms": 2,
      "molecules": [
        {
          "ligand": "sc74020_init",
          "atoms": [
            {
              "serial": 25,
              "name": "N",
              "kind": "sulfonamide",
              "label": "sulfonamide nitrogen",
              "neighbours": [
                "S22",
                "C26",
                "C34"
              ],
              "recommended": true,
              "retype": true
            },
            {
              "serial": 28,
              "name": "N",
              "kind": "tertiary_amine",
              "label": "tertiary amine nitrogen",
              "neighbours": [
                "C27",
                "C29",
                "C30"
              ],
              "recommended": true,
              "retype": true
            }
          ]
        }
      ],
      "truncated": false,
      "maps_have_n": true,
      "retype": {
        "molecules": 1,
        "atoms": 2,
        "rule": "recommended",
        "sha256": "1113f142ac6f441bd1f52e7c8d09eab9fd874e9261869deabec9fe3ba617bc90",
        "entries": [
          {
            "ligand": "sc74020_init",
            "atoms": [
              25,
              28
            ]
          }
        ]
      }
    }
  },
  "one": {
    "can_start": true,
    "blockers": [],
    "notices": [
      {
        "id": "ADG-NA-TZ:fakeadg",
        "code": "ADG-NA-TZ",
        "severity": "heads_up",
        "title": "1 of 1 molecules checked has a nitrogen typed NA that this zinc grid draws onto a TZ pseudo-atom.",
        "cause": "The AutoDock4Zn maps rely on an NA-TZ pair term (0.25 Å, 23.2135 kcal/mol: about -3.9 kcal/mol per atom at its best). Meeko types tertiary-amine and sulfonamide nitrogens NA, like aromatic ring nitrogens, and the term rewards every one of them far more than an oxygen that coordinates the zinc, about -0.6 kcal/mol.",
        "effect": "A pose can score well by putting such a nitrogen on the zinc instead of binding the way the molecule would. The results flag every top pose with an NA atom within 1 Å of a TZ atom. Retyping an atom from NA to N is a diagnostic: it removes this capture and does not by itself make a pose right. Nothing is retyped unless you choose it, and a choice is written in the plan and in the Methods text.",
        "raw": null,
        "subject": {
          "kind": "engine",
          "id": "fakeadg"
        },
        "fixes": [
          {
            "id": "retype_na",
            "label": "Retype 1 tertiary-amine and sulfonamide nitrogens in 1 molecules to N",
            "kind": "apply",
            "patch": [
              {
                "op": "add",
                "path": "/molecules/retype_rule",
                "value": "recommended"
              }
            ],
            "to": null,
            "command": null,
            "check_ids": null,
            "component": null
          },
          {
            "id": "retype_na:sc74020_init",
            "label": "Retype atom 28 of sc74020_init to N",
            "kind": "apply",
            "patch": [
              {
                "op": "add",
                "path": "/molecules/retype",
                "value": {
                  "sc74020_init": [
                    25,
                    28
                  ]
                }
              }
            ],
            "to": null,
            "command": null,
            "check_ids": null,
            "component": null
          }
        ],
        "evidence": "measured_here",
        "persistent": true,
        "group": "ADG-NA-TZ",
        "count": 1,
        "ligands": [
          "sc74020_init"
        ]
      },
      {
        "id": "ADG-NA-TZ-RETYPED:fakeadg",
        "code": "ADG-NA-TZ-RETYPED",
        "severity": "info",
        "title": "1 nitrogen atoms in 1 molecules are retyped from NA to N (your choice).",
        "cause": "The AutoDock4Zn maps rely on an NA-TZ pair term (0.25 Å, 23.2135 kcal/mol: about -3.9 kcal/mol per atom at its best); an atom typed N has no such term.",
        "effect": "Retyping is a diagnostic: it removes the capture and does not by itself make a pose right. The change is written in the plan and in the Methods text. An atom that can bind zinc, such as an azole nitrogen, is retyped only if you chose it.",
        "raw": null,
        "subject": {
          "kind": "engine",
          "id": "fakeadg"
        },
        "fixes": [],
        "evidence": "measured_here",
        "persistent": true,
        "group": "ADG-NA-TZ-RETYPED",
        "count": 1,
        "ligands": [
          "sc74020_init"
        ]
      }
    ],
    "na_tz": {
      "engines": [
        "fakeadg"
      ],
      "zinc_model": {
        "source": "maps_gpf",
        "receptor": "1hov_m01_tz.pdbqt",
        "gpf": "1hov_m01_tz.gpf",
        "tz_atoms": 1,
        "na_tz": {
          "r_A": 0.25,
          "epsilon_kcal_mol": 23.2135,
          "well_kcal_mol": -3.86
        },
        "oxygen_zn": {
          "r_A": 2.1,
          "epsilon_kcal_mol": 3.8453,
          "well_kcal_mol": -0.64
        }
      },
      "checked": 1,
      "total": 1,
      "with_na": 1,
      "atoms": 2,
      "molecules": [
        {
          "ligand": "sc74020_init",
          "atoms": [
            {
              "serial": 25,
              "name": "N",
              "kind": "sulfonamide",
              "label": "sulfonamide nitrogen",
              "neighbours": [
                "S22",
                "C26",
                "C34"
              ],
              "recommended": true,
              "retype": true
            },
            {
              "serial": 28,
              "name": "N",
              "kind": "tertiary_amine",
              "label": "tertiary amine nitrogen",
              "neighbours": [
                "C27",
                "C29",
                "C30"
              ],
              "recommended": true,
              "retype": false
            }
          ]
        }
      ],
      "truncated": false,
      "maps_have_n": true,
      "retype": {
        "molecules": 1,
        "atoms": 1,
        "rule": null,
        "sha256": "a9175685b7d1fa9e541cd7af243c706cf14f6d20d9dddebccaf080d0f8af9dc7",
        "entries": [
          {
            "ligand": "sc74020_init",
            "atoms": [
              25
            ]
          }
        ]
      }
    }
  },
  "stale": {
    "can_start": false,
    "blockers": [
      {
        "id": "E_NA_RETYPE_STALE:fakeadg",
        "code": "E_NA_RETYPE_STALE",
        "severity": "blocker",
        "title": "A retype names an atom that is not typed NA in the prepared molecule.",
        "cause": "sc74020_init: atom 99. The molecule may have been prepared again with other settings, so the atom numbers no longer mean the same atoms.",
        "effect": "Nothing is retyped until the answer matches the molecule: open the notice about NA atoms and choose again.",
        "raw": null,
        "subject": {
          "kind": "engine",
          "id": "fakeadg"
        },
        "fixes": [],
        "evidence": "measured_here",
        "persistent": true,
        "group": "E_NA_RETYPE_STALE",
        "count": 1,
        "ligands": [
          "sc74020_init"
        ]
      }
    ],
    "notices": [
      {
        "id": "ADG-NA-TZ:fakeadg",
        "code": "ADG-NA-TZ",
        "severity": "heads_up",
        "title": "1 of 1 molecules checked has a nitrogen typed NA that this zinc grid draws onto a TZ pseudo-atom.",
        "cause": "The AutoDock4Zn maps rely on an NA-TZ pair term (0.25 Å, 23.2135 kcal/mol: about -3.9 kcal/mol per atom at its best). Meeko types tertiary-amine and sulfonamide nitrogens NA, like aromatic ring nitrogens, and the term rewards every one of them far more than an oxygen that coordinates the zinc, about -0.6 kcal/mol.",
        "effect": "A pose can score well by putting such a nitrogen on the zinc instead of binding the way the molecule would. The results flag every top pose with an NA atom within 1 Å of a TZ atom. Retyping an atom from NA to N is a diagnostic: it removes this capture and does not by itself make a pose right. Nothing is retyped unless you choose it, and a choice is written in the plan and in the Methods text.",
        "raw": null,
        "subject": {
          "kind": "engine",
          "id": "fakeadg"
        },
        "fixes": [
          {
            "id": "retype_na",
            "label": "Retype 2 tertiary-amine and sulfonamide nitrogens in 1 molecules to N",
            "kind": "apply",
            "patch": [
              {
                "op": "add",
                "path": "/molecules/retype_rule",
                "value": "recommended"
              }
            ],
            "to": null,
            "command": null,
            "check_ids": null,
            "component": null
          },
          {
            "id": "retype_na:sc74020_init",
            "label": "Retype atom 25, atom 28 of sc74020_init to N",
            "kind": "apply",
            "patch": [
              {
                "op": "add",
                "path": "/molecules/retype",
                "value": {
                  "sc74020_init": [
                    25,
                    28,
                    99
                  ]
                }
              }
            ],
            "to": null,
            "command": null,
            "check_ids": null,
            "component": null
          }
        ],
        "evidence": "measured_here",
        "persistent": true,
        "group": "ADG-NA-TZ",
        "count": 1,
        "ligands": [
          "sc74020_init"
        ]
      }
    ],
    "na_tz": {
      "engines": [
        "fakeadg"
      ],
      "zinc_model": {
        "source": "maps_gpf",
        "receptor": "1hov_m01_tz.pdbqt",
        "gpf": "1hov_m01_tz.gpf",
        "tz_atoms": 1,
        "na_tz": {
          "r_A": 0.25,
          "epsilon_kcal_mol": 23.2135,
          "well_kcal_mol": -3.86
        },
        "oxygen_zn": {
          "r_A": 2.1,
          "epsilon_kcal_mol": 3.8453,
          "well_kcal_mol": -0.64
        }
      },
      "checked": 1,
      "total": 1,
      "with_na": 1,
      "atoms": 2,
      "molecules": [
        {
          "ligand": "sc74020_init",
          "atoms": [
            {
              "serial": 25,
              "name": "N",
              "kind": "sulfonamide",
              "label": "sulfonamide nitrogen",
              "neighbours": [
                "S22",
                "C26",
                "C34"
              ],
              "recommended": true,
              "retype": false
            },
            {
              "serial": 28,
              "name": "N",
              "kind": "tertiary_amine",
              "label": "tertiary amine nitrogen",
              "neighbours": [
                "C27",
                "C29",
                "C30"
              ],
              "recommended": true,
              "retype": false
            }
          ]
        }
      ],
      "truncated": false,
      "maps_have_n": true,
      "retype": {
        "molecules": 0,
        "atoms": 0,
        "rule": null,
        "sha256": null,
        "entries": []
      }
    }
  }
} as const;

export type NaTzState =
  /** No answer: the heads-up with its fixes, both nitrogens typed NA. */
  | 'open'
  /** `molecules.retype_rule = "recommended"`: both retyped, the RETYPED notice, the list sealed. */
  | 'rule'
  /** `molecules.retype = {sc74020_init: [25]}`: one atom retyped, the heads-up stays for the other. */
  | 'one'
  /** `molecules.retype = {sc74020_init: [99]}`: an atom that is not an NA atom of the file: the blocker, nothing resolved. */
  | 'stale';

/** The Plan of the control in one state of the answer, as the server computes it. Deep-copied: a test may change what it gets. */
export function naTzPlan(state: NaTzState, overrides: Partial<Plan> = {}): Plan {
  const part = JSON.parse(JSON.stringify(REAL[state])) as Pick<Plan, 'can_start' | 'blockers' | 'notices' | 'na_tz'>;
  return planDoc({ ...part, ...overrides });
}

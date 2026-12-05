// The receptor document a live Ligandry server sent for its cofactor sample (GET /api/receptors/{id}, API_CONTRACT 5.2), trimmed of the heavy report
// (`analysis`), the sequences, the centroids and the instances. Every other field is the server's own, in its own shape: `altlocs` is
// `{atoms, policy, near_pocket, labels}`, `hetero[].choice` is null until a person answers, the decisions' option patches are rooted at the receptor's
// choices (`/hetero/ZN`), and `choices.hetero` holds `null` for an unanswered group. Tests build their receptors from it, so a page that reads a shape
// the server does not send fails here (F229, F230).
import type { ReceptorDoc } from '../api';

const REAL = {
  "id": "adcc744e9f81",
  "name": "Cofactor fixture",
  "filename": "cofactor_fixture.pdb",
  "format": "pdb",
  "sha256": "c13a9a9a3bf3e81c079e1f37d8bd80dbf5cf38133712bde186ac1146c89017fe",
  "size_bytes": 17112,
  "created_at": "2026-12-05T16:58:44+0000",
  "updated_at": "2026-12-05T16:58:44+0000",
  "etag": "\"666fe77016a9f991\"",
  "source": {
    "kind": "sample",
    "pdb_id": null,
    "filename": "cofactor_fixture.pdb",
    "sample_id": "cofactor_fixture"
  },
  "is_example": true,
  "atoms": 214,
  "heavy_atoms": 214,
  "hydrogens": 0,
  "hydrogens_state": "absent",
  "models": 1,
  "model_chosen": 1,
  "chains": [
    {
      "id": "A",
      "kind": "protein",
      "residues": 10,
      "first_resnum": 1,
      "last_resnum": 10,
      "sequence": "MPRAYDLVVL",
      "gaps": [],
      "keep": true,
      "atoms": 82,
      "heavy_atoms": 82,
      "ca_only": false,
      "peptide": true,
      "seqres_residues": 14,
      "unmodelled": 4
    },
    {
      "id": "B",
      "kind": "protein",
      "residues": 10,
      "first_resnum": 1,
      "last_resnum": 10,
      "sequence": "MPRAYDLVVL",
      "gaps": [],
      "keep": true,
      "atoms": 81,
      "heavy_atoms": 81,
      "ca_only": false,
      "peptide": true,
      "seqres_residues": null,
      "unmodelled": null
    }
  ],
  "altlocs": {
    "atoms": 2,
    "policy": "highest_occupancy",
    "near_pocket": null,
    "labels": [
      "A",
      "B"
    ]
  },
  "waters": {
    "count": 3,
    "choice": "remove"
  },
  "hetero": [
    {
      "key": "FAD",
      "resname": "FAD",
      "chain": "A",
      "count": 1,
      "atoms": 15,
      "centroid": null,
      "category": "cofactor",
      "role_label": "flavin adenine dinucleotide",
      "role_source": "lookup",
      "default": null,
      "choice": null,
      "decision_id": "hetero_group:FAD",
      "per_engine": [
        {
          "engine": "autodock-gpu",
          "treatment": "part_of_receptor",
          "text": "AutoDock-GPU: part of the receptor"
        },
        {
          "engine": "gnina",
          "treatment": "part_of_receptor",
          "text": "GNINA: part of the receptor"
        },
        {
          "engine": "vina-gpu",
          "treatment": "part_of_receptor",
          "text": "Vina-GPU: part of the receptor"
        }
      ]
    },
    {
      "key": "NDP",
      "resname": "NDP",
      "chain": "A",
      "count": 1,
      "atoms": 15,
      "centroid": null,
      "category": "cofactor",
      "role_label": "NADPH",
      "role_source": "lookup",
      "default": null,
      "choice": null,
      "decision_id": "hetero_group:NDP",
      "per_engine": [
        {
          "engine": "autodock-gpu",
          "treatment": "part_of_receptor",
          "text": "AutoDock-GPU: part of the receptor"
        },
        {
          "engine": "gnina",
          "treatment": "part_of_receptor",
          "text": "GNINA: part of the receptor"
        },
        {
          "engine": "vina-gpu",
          "treatment": "part_of_receptor",
          "text": "Vina-GPU: part of the receptor"
        }
      ]
    },
    {
      "key": "GOL",
      "resname": "GOL",
      "chain": "A",
      "count": 2,
      "atoms": 12,
      "centroid": null,
      "category": "additive",
      "role_label": "glycerol",
      "role_source": "lookup",
      "default": "remove",
      "choice": "remove",
      "decision_id": null,
      "per_engine": [
        {
          "engine": "autodock-gpu",
          "treatment": "part_of_receptor",
          "text": "AutoDock-GPU: part of the receptor"
        },
        {
          "engine": "gnina",
          "treatment": "part_of_receptor",
          "text": "GNINA: part of the receptor"
        },
        {
          "engine": "vina-gpu",
          "treatment": "part_of_receptor",
          "text": "Vina-GPU: part of the receptor"
        }
      ]
    },
    {
      "key": "SO4",
      "resname": "SO4",
      "chain": "A",
      "count": 1,
      "atoms": 5,
      "centroid": null,
      "category": "additive",
      "role_label": "sulfate",
      "role_source": "lookup",
      "default": "remove",
      "choice": "remove",
      "decision_id": null,
      "per_engine": [
        {
          "engine": "autodock-gpu",
          "treatment": "part_of_receptor",
          "text": "AutoDock-GPU: part of the receptor"
        },
        {
          "engine": "gnina",
          "treatment": "part_of_receptor",
          "text": "GNINA: part of the receptor"
        },
        {
          "engine": "vina-gpu",
          "treatment": "part_of_receptor",
          "text": "Vina-GPU: part of the receptor"
        }
      ]
    },
    {
      "key": "ZN",
      "resname": "ZN",
      "chain": "A",
      "count": 1,
      "atoms": 1,
      "centroid": null,
      "category": "metal",
      "role_label": "zinc",
      "role_source": "lookup",
      "default": null,
      "choice": null,
      "decision_id": "hetero_group:ZN",
      "per_engine": [
        {
          "engine": "autodock-gpu",
          "treatment": "part_of_receptor",
          "text": "AutoDock-GPU: part of the receptor"
        },
        {
          "engine": "gnina",
          "treatment": "part_of_receptor",
          "text": "GNINA: part of the receptor"
        },
        {
          "engine": "vina-gpu",
          "treatment": "part_of_receptor",
          "text": "Vina-GPU: part of the receptor"
        }
      ]
    }
  ],
  "nonstandard_residues": [
    {
      "resname": "MSE",
      "count": 1,
      "mapping": "MET",
      "choice": null,
      "decision_id": "nonstandard_residue:MSE"
    }
  ],
  "disulfides": [],
  "ph": 7.4,
  "ph_used": true,
  "ph_recommended": [
    6.0,
    8.0
  ],
  "histidines": [],
  "flexibility": {
    "treatment": "rigid",
    "text": "The protein is held still for AutoDock-GPU, Vina-GPU and GNINA. Flexible side chains are not available yet.",
    "available": false,
    "reason": "Flexible side chains are not available yet in this version: no engine path is verified end to end (receptor_flex is false)."
  },
  "notices": [
    {
      "id": "T-ALTLOC",
      "code": "T-ALTLOC",
      "severity": "info",
      "title": "2 atoms have two possible positions. Using the more likely one (A).",
      "cause": null,
      "effect": null,
      "raw": null,
      "subject": null,
      "fixes": [],
      "evidence": null,
      "persistent": false
    },
    {
      "id": "T-WATER",
      "code": "T-WATER",
      "severity": "info",
      "title": "3 waters are removed. Keep crystallographic waters only if you know a bridging water matters.",
      "cause": null,
      "effect": null,
      "raw": null,
      "subject": null,
      "fixes": [
        {
          "id": "keep-waters",
          "label": "Keep waters",
          "kind": "apply",
          "patch": [
            {
              "op": "replace",
              "path": "/waters",
              "value": "keep"
            }
          ],
          "to": null,
          "command": null,
          "check_ids": null,
          "component": null
        }
      ],
      "evidence": null,
      "persistent": false
    },
    {
      "id": "T-ADDITIVES",
      "code": "T-ADDITIVES",
      "severity": "info",
      "title": "Removed as crystallisation additives: glycerol (GOL) x2, sulfate (SO4) x1.",
      "cause": null,
      "effect": null,
      "raw": null,
      "subject": null,
      "fixes": [
        {
          "id": "keep-GOL",
          "label": "Keep GOL",
          "kind": "apply",
          "patch": [
            {
              "op": "add",
              "path": "/additives/GOL",
              "value": "keep"
            }
          ],
          "to": null,
          "command": null,
          "check_ids": null,
          "component": null
        },
        {
          "id": "keep-SO4",
          "label": "Keep SO4",
          "kind": "apply",
          "patch": [
            {
              "op": "add",
              "path": "/additives/SO4",
              "value": "keep"
            }
          ],
          "to": null,
          "command": null,
          "check_ids": null,
          "component": null
        }
      ],
      "evidence": null,
      "persistent": false
    }
  ],
  "decisions": [
    {
      "id": "hetero_group:FAD",
      "kind": "hetero_group",
      "question": "FAD x1 found (flavin adenine dinucleotide). Cofactors shape many pockets. Keep it as part of the protein?",
      "required": true,
      "options": [
        {
          "id": "keep",
          "label": "Keep as part of the protein",
          "consequence": "AutoDock-GPU, GNINA, Vina-GPU: part of the receptor · DynamicBind: always removes them · Boltz-2: reads the sequence only, ignores them. Not verified: how receptor preparation treats kept cofactors.",
          "recommended": null,
          "patch": [
            {
              "op": "add",
              "path": "/hetero/FAD",
              "value": "keep"
            }
          ],
          "needs_ack": null
        },
        {
          "id": "remove",
          "label": "Remove",
          "consequence": "The pocket is searched as if the group were absent.",
          "recommended": null,
          "patch": [
            {
              "op": "add",
              "path": "/hetero/FAD",
              "value": "remove"
            }
          ],
          "needs_ack": null
        }
      ],
      "affects": {
        "ligands": 0,
        "engines": [
          "autodock-gpu",
          "gnina",
          "vina-gpu"
        ]
      },
      "answered_by": null
    },
    {
      "id": "hetero_group:NDP",
      "kind": "hetero_group",
      "question": "NDP x1 found (NADPH). Cofactors shape many pockets. Keep it as part of the protein?",
      "required": true,
      "options": [
        {
          "id": "keep",
          "label": "Keep as part of the protein",
          "consequence": "AutoDock-GPU, GNINA, Vina-GPU: part of the receptor · DynamicBind: always removes them · Boltz-2: reads the sequence only, ignores them. Not verified: how receptor preparation treats kept cofactors.",
          "recommended": null,
          "patch": [
            {
              "op": "add",
              "path": "/hetero/NDP",
              "value": "keep"
            }
          ],
          "needs_ack": null
        },
        {
          "id": "remove",
          "label": "Remove",
          "consequence": "The pocket is searched as if the group were absent.",
          "recommended": null,
          "patch": [
            {
              "op": "add",
              "path": "/hetero/NDP",
              "value": "remove"
            }
          ],
          "needs_ack": null
        }
      ],
      "affects": {
        "ligands": 0,
        "engines": [
          "autodock-gpu",
          "gnina",
          "vina-gpu"
        ]
      },
      "answered_by": null
    },
    {
      "id": "hetero_group:ZN",
      "kind": "hetero_group",
      "question": "ZN x1 found (zinc). Metal ions often sit in the active site. Keep it as part of the protein?",
      "required": true,
      "options": [
        {
          "id": "keep",
          "label": "Keep as part of the protein",
          "consequence": "AutoDock-GPU, GNINA, Vina-GPU: part of the receptor · DynamicBind: always removes them · Boltz-2: reads the sequence only, ignores them. Not verified: how receptor preparation treats kept cofactors.",
          "recommended": null,
          "patch": [
            {
              "op": "add",
              "path": "/hetero/ZN",
              "value": "keep"
            }
          ],
          "needs_ack": null
        },
        {
          "id": "remove",
          "label": "Remove",
          "consequence": "The pocket is searched as if the group were absent.",
          "recommended": null,
          "patch": [
            {
              "op": "add",
              "path": "/hetero/ZN",
              "value": "remove"
            }
          ],
          "needs_ack": null
        }
      ],
      "affects": {
        "ligands": 0,
        "engines": [
          "autodock-gpu",
          "gnina",
          "vina-gpu"
        ]
      },
      "answered_by": null
    },
    {
      "id": "nonstandard_residue:MSE",
      "kind": "nonstandard_residue",
      "question": "MSE x1 found. Treat them as methionine?",
      "required": true,
      "options": [
        {
          "id": "treat",
          "label": "Treat as methionine",
          "consequence": "The residue is renamed MET and its extra atom replaced (MSE: selenium becomes sulfur).",
          "recommended": null,
          "patch": [
            {
              "op": "add",
              "path": "/nonstandard/MSE",
              "value": "MET"
            }
          ],
          "needs_ack": null
        },
        {
          "id": "remove",
          "label": "Remove",
          "consequence": "The residue is deleted, leaving a gap in the chain.",
          "recommended": null,
          "patch": [
            {
              "op": "add",
              "path": "/nonstandard/MSE",
              "value": "remove"
            }
          ],
          "needs_ack": null
        }
      ],
      "affects": {
        "ligands": 0,
        "engines": [
          "autodock-gpu",
          "gnina",
          "vina-gpu"
        ]
      },
      "answered_by": null
    }
  ],
  "prepared": null,
  "prepared_state": {
    "state": "none",
    "text": null,
    "error": null,
    "job_id": null
  },
  "pockets": [
    {
      "id": "pk_cbc93226",
      "name": "Around FAD",
      "box": {
        "center": [
          80.22,
          89.69,
          112.81
        ],
        "size": [
          21.0,
          8.25,
          8.25
        ],
        "size_snapped": [
          21.0,
          8.25,
          8.25
        ],
        "spacing": 0.375,
        "intervals": [
          56,
          22,
          22
        ],
        "points": [
          57,
          23,
          23
        ],
        "volume_A3": 1429.3,
        "padding": 4.0,
        "source": {
          "way": "ligand",
          "detail": "Around FAD: its extent plus 4 Å on every side."
        },
        "snapped_notes": []
      },
      "created_at": "2026-12-05T16:58:44+0000"
    }
  ],
  "references": [],
  "redock": null,
  "used_by": [],
  "prepare_job": null,
  "status": "needs_you",
  "open_decisions": 4,
  "residues": 20,
  "choices": {
    "chains": [
      "A",
      "B"
    ],
    "model": 1,
    "altloc": "highest_occupancy",
    "waters": "remove",
    "selected_waters": [],
    "additives": {
      "GOL": "remove",
      "SO4": "remove"
    },
    "hetero": {
      "FAD": null,
      "NDP": null,
      "ZN": null
    },
    "nonstandard": {
      "MSE": null
    },
    "ph": 7.4,
    "histidines": {},
    "as_is": false
  },
  "analysis_backend": "worker",
  "gzipped": false,
  "created": 1796489924.0997984
} as const;

/** The real document, with `overrides` laid over its top-level fields. Deep-copied: a test may change what it gets. */
export function receptorDoc(overrides: Record<string, unknown> = {}): ReceptorDoc {
  return { ...(JSON.parse(JSON.stringify(REAL)) as Record<string, unknown>), ...overrides } as unknown as ReceptorDoc;
}

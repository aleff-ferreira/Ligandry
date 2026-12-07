"""Run the CellGemma model card's own `ExpressionDecoder` (torch) on arrays handed over as .npz files.

Used by tests/test_cellgemma_core.py with a Python that has torch (LIGANDRY_TEST_TORCH_PYTHON), to prove that the numpy decoder of
ligandry/cellgemma.py gives the same numbers. The class below is copied from the model card
(https://huggingface.co/google/cellgemma-e4b, "Getting Started"), unchanged.

    python cellgemma_torch_reference.py weights.npz inputs.npz out.npy 12 32,32,32
"""

import sys

import numpy as np
import torch
from torch import nn


class ExpressionDecoder(nn.Module):
    """MLP decoder that predicts the expression change relative to baseline.
    The raw output goes through an ELU-like activation scaled by the control
    expression. This keeps negative deltas above baseline, so the predicted
    expression (baseline + delta) is never negative.
    Args:
        input_dim: Size of the input feature vector.
        hidden_dims: Hidden layer widths.
        max_exp_arg: Clamp on the exponent to avoid overflow.
    """
    def __init__(self, input_dim, hidden_dims, max_exp_arg=88.0):
        super().__init__()
        self.input_dim = input_dim
        self.max_exp_arg = max_exp_arg
        self.bn0 = nn.BatchNorm1d(input_dim + 1)
        layers, d = [self.bn0], input_dim + 1
        for h in hidden_dims:
            layers += [nn.Linear(d, h), nn.ReLU()]
            d = h
        self.mlp = nn.Sequential(*layers, nn.Linear(d, 1))

    def forward(self, features, control_expression):
        eps, ctrl = 1e-6, control_expression.view(-1, 1)
        x = self.mlp(torch.cat([features, ctrl], dim=1))
        ctrl_safe = ctrl - torch.where(x >= 0, eps, -eps)
        exp_term = (x / ctrl_safe).clamp(max=self.max_exp_arg)
        neg_delta = ctrl_safe * (torch.exp(exp_term) - 1.0)
        return torch.where(x > 0, x, neg_delta) + eps


def main(weights: str, inputs: str, out: str, input_dim: str, hidden: str) -> None:
    state = {k: torch.from_numpy(v) for k, v in np.load(weights).items()}
    decoder = ExpressionDecoder(int(input_dim), [int(h) for h in hidden.split(",")])
    decoder.load_state_dict(state)
    decoder.eval()
    data = np.load(inputs)
    with torch.no_grad():
        deltas = decoder(torch.tensor(data["features"]), torch.tensor(data["ctrl"]))
    np.save(out, deltas.cpu().numpy().flatten())


if __name__ == "__main__":
    main(*sys.argv[1:6])

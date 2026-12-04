"""Train with a held-out test set and atomically export a static opset-10 graph."""

import hashlib
import json
import os
from pathlib import Path
from tempfile import TemporaryDirectory

import numpy as np
import onnx
from sklearn.metrics import accuracy_score, roc_auc_score
from sklearn.model_selection import train_test_split
import torch

from model import FEATURES, SEED, RiskMLP, wallet_dataset
from ezkl_utils import ARTIFACTS


def train_and_export(root=ARTIFACTS, hidden=(32, 16), *, heldout_path=None):
    torch.manual_seed(SEED)
    torch.set_num_threads(1)
    torch.use_deterministic_algorithms(True)
    x, y = wallet_dataset()
    train, test = train_test_split(np.arange(len(y)), test_size=0.2, random_state=SEED, stratify=y)
    inputs, labels = torch.from_numpy(x[train]), torch.from_numpy(y[train])
    model = RiskMLP(hidden)
    optimizer = torch.optim.Adam(model.parameters(), lr=0.002)
    for _ in range(32):
        for batch in torch.randperm(len(train)).split(128):
            optimizer.zero_grad()
            loss = torch.nn.functional.cross_entropy(model(inputs[batch]), labels[batch])
            loss.backward()
            optimizer.step()

    model.eval()
    with torch.no_grad():
        probabilities = model(torch.from_numpy(x[test])).softmax(dim=1).numpy()
    root.mkdir(parents=True, exist_ok=True)
    if heldout_path is not None:
        np.savez(heldout_path, features=x[test], labels=y[test], probabilities=probabilities, indices=test)
    with TemporaryDirectory(dir=root) as tmp:
        graph = Path(tmp) / "network.onnx"
        torch.onnx.export(model, (torch.zeros(1, len(FEATURES)),), graph, opset_version=10,
                          dynamo=False, input_names=["features"], output_names=["logits"])
        exported = onnx.load(graph)
        onnx.checker.check_model(exported)
        shape = [dim.dim_value for dim in exported.graph.input[0].type.tensor_type.shape.dim]
        if shape != [1, len(FEATURES)] or exported.opset_import[0].version != 10:
            raise ValueError("expected a static [1,12] opset-10 graph")
        metrics = {
            "seed": SEED, "trainRows": len(train), "testRows": len(test), "testHighRisk": int(y[test].sum()),
            "testAccuracy": float(accuracy_score(y[test], probabilities.argmax(axis=1))),
            "testAuc": float(roc_auc_score(y[test], probabilities[:, 1])),
        }
        # Keep calibration rows from the training partition inside the same atomic export as the weights.
        onnx.helper.set_model_props(exported, {
            "calibration": json.dumps(x[train[:16]].tolist()), "feature_order": json.dumps(FEATURES),
        })
        onnx.save(exported, graph)
        metrics["onnxSha256"] = hashlib.sha256(graph.read_bytes()).hexdigest()
        os.replace(graph, root / "network.onnx")
        report = Path(tmp) / "training.json"
        report.write_text(json.dumps(metrics, indent=2) + "\n")
        os.replace(report, root / "training.json")
    print(json.dumps(metrics), flush=True)
    return metrics


if __name__ == "__main__":
    train_and_export()

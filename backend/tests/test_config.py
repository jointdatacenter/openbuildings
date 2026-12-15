import json
from unittest.mock import patch

from backend.app.core import config


class FakeResponse:
    def __init__(self, payload):
        self.payload = payload

    def read(self):
        return json.dumps(self.payload).encode()

    def __enter__(self):
        return self

    def __exit__(self, *args):
        return None


def test_get_latest_overture_release_from_stac():
    config.get_latest_overture_release.cache_clear()
    with patch(
        "urllib.request.urlopen",
        return_value=FakeResponse({"latest": "2026-08-19.0"}),
    ):
        assert config.get_latest_overture_release() == "2026-08-19.0"


def test_get_latest_overture_release_falls_back_on_network_error():
    config.get_latest_overture_release.cache_clear()
    with patch("urllib.request.urlopen", side_effect=OSError("network down")):
        assert config.get_latest_overture_release() == config._FALLBACK_RELEASE

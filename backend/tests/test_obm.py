from backend.app.core.obm import parse_gem_height, _get_matching_quadkeys


def test_gem_h_exact_stories():
    h, f = parse_gem_height("H:2")
    assert f == 2
    assert h == 6.0  # 2 * 3m

def test_gem_hbet_range():
    h, f = parse_gem_height("HBET:1-3")
    assert f == 2  # avg(1,3) rounded
    assert h == 6.0

def test_gem_happ_approx():
    h, f = parse_gem_height("HAPP:3")
    assert f == 3
    assert h == 9.0

def test_gem_hht_meters():
    h, f = parse_gem_height("HHT:10.0")
    assert h == 10.0
    assert f == 3  # 10/3 rounded

def test_gem_none():
    assert parse_gem_height(None) == (None, None)
    assert parse_gem_height("") == (None, None)
    assert parse_gem_height("UNKNOWN") == (None, None)

def test_quadkey_matching_kenya():
    """Kenya camps bbox should match at least one quadkey."""
    matches = _get_matching_quadkeys(40.2, -0.1, 40.5, 0.25)
    assert len(matches) > 0
    # All quadkeys should be 6 chars (zoom 6)
    for qk in matches:
        assert len(qk) == 6

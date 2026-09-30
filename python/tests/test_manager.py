import pytest

from base_app.errors import UserError
from base_app.project.file import IncompatibleProjectFileError
from base_app.project.manager import ProjectManager
from conftest import APP_ID, APP_VERSION, ToyProject


@pytest.fixture
def pm():
    return ProjectManager(ToyProject, APP_ID, APP_VERSION)


def test_starts_closed(pm):
    assert not pm.is_open and not pm.dirty
    assert pm.status()["status"] == "closed"
    with pytest.raises(UserError, match="No project"):
        pm.project


def test_new_open_dirty_clean(pm):
    p = pm.new()
    assert pm.is_open and pm.project is p and not pm.dirty
    pm.mark_dirty()
    assert pm.status()["dirty"] and pm.status()["status"] == "open"
    pm.mark_clean()
    assert not pm.dirty


def test_mark_dirty_without_project_is_a_noop(pm):
    pm.mark_dirty()
    assert not pm.dirty


def test_rev_is_monotonic_and_never_reset(pm):
    seen = [pm.rev]
    pm.new(); seen.append(pm.bump())
    raw, _ = pm.save_bytes()
    pm.open_bytes(raw, "a.toy"); seen.append(pm.bump())
    pm.close(); seen.append(pm.bump())
    assert seen == sorted(set(seen))


def test_save_names_and_clears_dirty(pm):
    pm.new()
    pm.project.items[1] = "a"
    pm.mark_dirty()
    raw, name = pm.save_bytes()
    assert name == "Untitled.toy" and not pm.dirty
    _, name = pm.save_bytes("mine")
    assert name == "mine.toy"
    _, name = pm.save_bytes("Other.TOY")
    assert name == "Other.TOY"
    _, name = pm.save_bytes()
    assert name == "Other.TOY"  # remembered


def test_snapshot_does_not_touch_flags_or_name(pm):
    pm.new(); pm.mark_dirty()
    pm.snapshot()
    assert pm.dirty and pm.file_name is None


def test_open_replaces_project_and_clears_dirty(pm):
    pm.new(); pm.project.items[5] = "x"
    raw, _ = pm.save_bytes("f.toy")
    pm.new(); pm.mark_dirty()
    pm.open_bytes(raw, "f.toy")
    assert pm.project.items == {5: "x"} and not pm.dirty
    assert pm.file_name == "f.toy"


def test_failed_open_leaves_current_project_untouched(pm):
    cur = pm.new(); pm.mark_dirty()
    with pytest.raises(IncompatibleProjectFileError):
        pm.open_bytes(b"garbage", "x.toy")
    assert pm.project is cur and pm.dirty and pm.file_name is None


def test_close(pm):
    pm.new(); pm.mark_dirty(); pm.close()
    assert not pm.is_open and not pm.dirty

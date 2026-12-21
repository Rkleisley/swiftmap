import pathlib

class LayerConfig:
    def __init__(self, **kwargs):
        self.__dict__.update(kwargs)
        
    def to_dict(self):
        return self.__dict__
        
    def get(self, key, default=None):
        return self.__dict__.get(key, default)
        
    def __getitem__(self, key):
        return self.__dict__[key]
        
    def __setitem__(self, key, value):
        self.__dict__[key] = value
        
    def __getattr__(self, name):
        if name.startswith("__") and name.endswith("__"):
            raise AttributeError(f"'LayerConfig' object has no attribute '{name}'")
        try:
            return self.__dict__[name]
        except KeyError:
            if name == "visible":
                return True
            return None

    def __setattr__(self, name, value):
        self.__dict__[name] = value

    def __contains__(self, key):
        return key in self.__dict__

    def keys(self):
        # dict(layer) and {**layer} read keys() then __getitem__. Without this,
        # __getattr__ answered `keys` with None -- like any unknown attribute --
        # and the failure was "'NoneType' object is not callable", a long way
        # from the cause.
        return self.__dict__.keys()

_STATIC_DIR = pathlib.Path(__file__).parent / "static"


def _widget_css_path():
    return _STATIC_DIR / "widget.css"


def _load_esm():
    """
    Returns the built anywidget bundle.

    The JS is a real ES module graph under src/ and is bundled by esbuild (`npm run build`),
    which writes the artifact here. The same source also builds to dist/ for npm consumers,
    so the browser bundle and the Python widget are never separate implementations.
    """
    bundle = _STATIC_DIR / "widget.js"
    if not bundle.exists():
        # Two ways to get here: a source checkout never built, or a re-packaged copy
        # (vendored under another name, rebuilt into a network's own wheel) whose
        # pyproject left the built files out. The package can't import in the second
        # case, so point at verify.py by path: it needs nothing but the stdlib.
        verify = _STATIC_DIR.parent / "verify.py"
        raise FileNotFoundError(
            f"swiftmap's JavaScript bundle is missing at {bundle}.\n"
            "In a source checkout it is a build artifact: run `npm install && npm run build` "
            "in the repo root.\n"
            "In a re-packaged or vendored copy, its wheel dropped the built files: run "
            f"`python {verify}` to list what is missing and the package-data to add."
        )
    return bundle.read_text(encoding="utf-8")

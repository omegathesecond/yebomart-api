"""Exercise the worker with cold caches and production-like permissions."""
import os
from pathlib import Path
import unittest

import pymatting
import rembg


class RuntimeCacheTest(unittest.TestCase):
    def test_unprivileged_import_populates_writable_numba_cache(self):
        self.assertNotEqual(os.geteuid(), 0)
        self.assertFalse(os.access(Path(pymatting.__file__).parent, os.W_OK))
        for name in ('NUMBA_CACHE_DIR', 'XDG_CACHE_HOME'):
            path = Path(os.environ[name])
            self.assertTrue(path.is_dir(), name)
            self.assertTrue(os.access(path, os.W_OK), name)
        self.assertTrue(list(Path(os.environ['NUMBA_CACHE_DIR']).rglob('*.nbc')))
        self.assertTrue(callable(rembg.remove))

"""QueryForge."""
__version__ = "0.1.0"

import os

# transformers would otherwise fetch kernel code from the Hub at import time of a model: remote code,
# which this project never runs. Must be set before transformers is imported.
os.environ["USE_HUB_KERNELS"] = "NO"

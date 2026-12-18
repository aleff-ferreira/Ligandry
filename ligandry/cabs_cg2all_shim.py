"""`convert_cg2all` with its data loader in this process. Run it with the cg2all environment's Python:

    <cg2all env>/bin/python cabs_cg2all_shim.py <the arguments convert_cg2all takes>

cg2all builds a data loader with worker processes even for one structure, and a worker process needs a POSIX semaphore, which lives in
/dev/shm. The hosted workstation gives a confined process no access to /dev/shm (it would be a place where one account's process could
leave something for another's), so the unmodified command stops there. One structure needs no worker: this file makes the loader read it in
the calling process and then hands over to cg2all's own `main`, so the answer is the same and the program is not changed on disk.
"""

import sys

import dgl

_original = dgl.dataloading.GraphDataLoader


def _in_process(*args, **kwargs):
    kwargs["num_workers"] = 0
    return _original(*args, **kwargs)


dgl.dataloading.GraphDataLoader = _in_process

from cg2all.script.convert_cg2all import main  # noqa: E402

if __name__ == "__main__":
    sys.exit(main())

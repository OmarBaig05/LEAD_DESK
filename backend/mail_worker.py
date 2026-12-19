"""Independent Windows worker for scheduled Gmail delivery."""
import argparse
import os
import time
from pathlib import Path


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--data', required=True, type=Path)
    parser.add_argument('--watch', action='store_true')
    args = parser.parse_args()
    os.environ['LEADDESK_DATA'] = str(args.data.resolve())
    from .main import check_mail_row, mark_mail_sent
    from .mail_scheduler import MailQueue, worker_lock

    queue = MailQueue(args.data)

    def deliver():
        with worker_lock(args.data, 'mail-send.lock') as acquired:
            if acquired:
                while queue.run_one(check_mail_row, mark_mail_sent):
                    time.sleep(1)

    if args.watch:
        with worker_lock(args.data, 'mail-watch.lock') as acquired:
            if not acquired:
                return
            while True:
                try:
                    deliver()
                except Exception:
                    # The next pass retries local-storage availability. Claimed messages
                    # with an uncertain delivery outcome are never automatically resent.
                    pass
                time.sleep(5)
    else:
        deliver()


if __name__ == '__main__':
    main()

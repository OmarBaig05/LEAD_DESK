import os
import tempfile
from backend import main
from pathlib import Path
import uvicorn
import threading
import time
from fastapi import Response

@main.app.post("/api/test-shutdown")
def shutdown():
    def stop():
        time.sleep(.2)
        os._exit(0)
    threading.Thread(target=stop,daemon=True).start()
    return Response(status_code=204)

main.app.router.routes.insert(0, main.app.router.routes.pop())
store=tempfile.TemporaryDirectory()
main.DATA=Path(store.name)
main.DB=main.DATA/'test.sqlite3'
main.webbrowser.open_new_tab=lambda _: True
uvicorn.run(main.app,host='127.0.0.1',port=8765)

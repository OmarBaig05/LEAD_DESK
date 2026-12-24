import threading
import time
import webbrowser
import uvicorn

URL='http://127.0.0.1:8000'

def open_when_ready(server):
    for _ in range(100):
        if server.started:
            webbrowser.open_new_tab(URL)
            return
        if server.should_exit:
            return
        time.sleep(.15)

if __name__=='__main__':
    server = uvicorn.Server(uvicorn.Config('backend.main:app', host='127.0.0.1', port=8000))
    threading.Thread(target=open_when_ready, args=(server,), daemon=True).start()
    server.run()

import threading
import time
import urllib.request
import webbrowser
import uvicorn

URL='http://127.0.0.1:8000'

def open_when_ready():
    for _ in range(100):
        try:
            with urllib.request.urlopen(URL+'/api/datasets',timeout=1) as response:
                if response.status==200:
                    webbrowser.open_new_tab(URL)
                    return
        except OSError:
            time.sleep(.15)

if __name__=='__main__':
    threading.Thread(target=open_when_ready,daemon=True).start()
    uvicorn.run('backend.main:app',host='127.0.0.1',port=8000)

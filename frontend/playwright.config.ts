import {defineConfig} from '@playwright/test'
export default defineConfig({
 testDir:'./tests',
 use:{baseURL:'http://127.0.0.1:8765',headless:true,viewport:{width:1440,height:900},channel:'chrome'},
 workers:1,
 webServer:{command:'python -m backend.e2e_server',cwd:'..',url:'http://127.0.0.1:8765',reuseExistingServer:false,timeout:30000}
})

# -*- coding: utf-8 -*-
"""根目录兼容入口：实际应用在 app/main.py。"""
from app.main import app

if __name__ == "__main__":
    import uvicorn

    uvicorn.run(app, host="127.0.0.1", port=8000, reload=True)

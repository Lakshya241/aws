import os
from collections import Counter


def detect_languages(file_list):
    ext_map = {
        ".py": "Python",
        ".js": "JavaScript",
        ".jsx": "React JSX",
        ".ts": "TypeScript",
        ".tsx": "React TSX",
        ".html": "HTML",
        ".css": "CSS",
        ".java": "Java",
        ".go": "Go",
        ".rs": "Rust",
        ".rb": "Ruby",
        ".php": "PHP",
        ".cpp": "C++",
        ".c": "C",
        ".md": "Markdown",
        ".json": "JSON",
    }

    counter = Counter()

    for file in file_list:
        _, ext = os.path.splitext(file.lower())
        if ext in ext_map:
            counter[ext_map[ext]] += 1

    return dict(counter)


def detect_entry_points(file_list):
    entry_points = []
    entry_names = {
        "main.py", "app.py", "server.py", "run.py",
        "index.js", "server.js", "app.js", "main.jsx",
        "main.tsx", "app.jsx", "app.tsx", "index.tsx",
        "main.java", "package.json", "readme.md",
    }

    for file in file_list:
        filename = os.path.basename(file).lower()
        if filename in entry_names:
            entry_points.append(file)

    return entry_points[:12]


def detect_largest_files(file_list, top_n=5):
    file_sizes = []

    for file in file_list:
        try:
            size = os.path.getsize(file)
            file_sizes.append((file, size))
        except:
            continue

    file_sizes.sort(key=lambda x: x[1], reverse=True)

    return [file for file, _ in file_sizes[:top_n]]
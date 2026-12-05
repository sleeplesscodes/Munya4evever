# app.py
import streamlit as st
from analyze import analyze  # the function from the previous script
import tempfile

st.title("House Damage Analyzer")
files = st.file_uploader("Upload photos", type=["jpg", "jpeg", "png"],
                         accept_multiple_files=True)

if files and st.button("Analyze"):
    for f in files:
        st.image(f, width=400)
        with st.spinner("Analyzing..."):
            with tempfile.NamedTemporaryFile(delete=False, suffix=".jpg") as tmp:
                tmp.write(f.read())
            result = analyze(tmp.name, media_type=f.type)

        st.caption(f"Area: {result['area']} · Image quality: {result['image_quality']}")
        for item in result["findings"]:
            icon = {"low": "🟡", "moderate": "🟠", "high": "🔴"}[item["severity"]]
            st.markdown(f"**{icon} {item['type']}** ({item['confidence']:.0%} confidence)")
            st.write(f"{item['location']} → {item['recommended_action']}")
        st.info(result["limitations"])